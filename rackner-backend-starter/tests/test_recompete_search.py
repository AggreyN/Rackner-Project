"""The recompete radar: right industry, whole window, real keyword search.

It used to take the first 25 awards by end date from every industry, so the
page showed one day's worth of copy paper and construction.
"""

import datetime
import threading
import time
from concurrent.futures import ThreadPoolExecutor

import pytest

from app import config
from app.database import SessionLocal
from app.models import Opportunity
from app.routes import opportunities
from app.services import usaspending
from app.services.http import UpstreamError

TODAY = datetime.date(2026, 12, 16)
_REAL = usaspending.expiring_awards  # conftest stubs it out for every test


@pytest.fixture(autouse=True)
def real_search(monkeypatch):
    monkeypatch.setattr(usaspending, "expiring_awards", _REAL)


def _row(end: datetime.date, n: int, amount: float = 1e6, agency: str = "Department of Energy") -> dict:
    return {
        "generated_internal_id": f"CONT_AWD_{end:%Y%m%d}{n}_9700_-NONE-_-NONE-",
        "Award ID": f"{end:%Y%m%d}{n}", "Description": f"IT SERVICES {n}", "naics_code": "541512",
        "End Date": end.isoformat(), "Award Amount": amount, "Awarding Agency": agency,
    }


@pytest.fixture
def api(monkeypatch):
    """USAspending with three awards ending every day, sorted by end date."""
    calls = []

    def post(url, *, service, json, timeout):
        calls.append(json)
        start = datetime.date.fromisoformat(json["last_record_sort_value"])
        return {"results": [
            _row(start + datetime.timedelta(days=d), n, amount=1e6 * (n + 1))
            for d in range(34) for n in range(3)
        ][:100]}

    monkeypatch.setattr(usaspending, "post_json", post)
    return calls


def _months(rows):
    return {(datetime.date.fromisoformat(r["expiry_date"]) - TODAY).days // 30.44 for r in rows}


def test_results_cover_the_whole_window_not_its_first_day(api):
    rows = usaspending.expiring_awards(from_months=12, to_months=18, limit=12, today=TODAY)
    assert len(rows) == 12
    assert len(_months(rows)) >= 6
    # Any prefix is spread too: the Overview takes fewer rows than the page.
    ends = [datetime.date.fromisoformat(r["expiry_date"]) for r in rows[:3]]
    assert (max(ends) - min(ends)).days > 100
    ends = [datetime.date.fromisoformat(r["expiry_date"]) for r in rows]
    assert min(ends) >= TODAY + datetime.timedelta(days=365)
    assert max(ends) <= TODAY + datetime.timedelta(days=548)


def test_slices_never_repeat_an_award_and_stay_bounded(api):
    rows = usaspending.expiring_awards(from_months=0, to_months=24, limit=5000, today=TODAY)
    assert len({r["id"] for r in rows}) == len(rows)
    assert len(api) == 8


def test_filters_by_plan_industry_and_size(api):
    plan = {"naics_codes": [
        "541519", " 5415 ", "541512 Computer Systems Design", "54151", "IT services", "", None, "5415123",
    ]}
    usaspending.expiring_awards(lifecycle=plan, today=TODAY)
    assert api
    for body in api:
        assert body["filters"]["naics_codes"] == {"require": ["541519", "5415", "541512"]}
        assert body["filters"]["award_amounts"] == [{"lower_bound": config.RECOMPETE_MIN_VALUE}]
        assert "keywords" not in body["filters"]


@pytest.mark.parametrize("plan", [None, {"naics_codes": []}, {"naics_codes": ["n/a"]}])
def test_no_usable_plan_codes_falls_back_to_it_services(api, plan):
    usaspending.expiring_awards(lifecycle=plan, today=TODAY)
    assert api[0]["filters"]["naics_codes"] == {"require": config.RECOMPETE_DEFAULT_NAICS}


def test_a_keyword_searches_every_industry(api):
    usaspending.expiring_awards(keyword="zero trust", lifecycle={"naics_codes": ["541519"]}, today=TODAY)
    assert api[0]["filters"]["keywords"] == ["zero trust"]
    assert "naics_codes" not in api[0]["filters"]


def test_best_fit_then_largest_leads_each_slice(monkeypatch):
    day = TODAY + datetime.timedelta(days=370)
    rows = [_row(day, 1, 9e6), _row(day, 2, 5e7), _row(day, 3, 1e6, agency="Department of the Navy")]
    monkeypatch.setattr(usaspending, "post_json", lambda *a, **k: {"results": rows})
    plan = {"naics_codes": ["541512"], "target_agencies": ["Department of the Navy"]}

    def order(lifecycle):
        found = usaspending.expiring_awards(from_months=12, to_months=13, lifecycle=lifecycle, today=TODAY)
        return [r["solicitation_number"][-1] for r in found]

    assert order(plan) == ["3", "2", "1"]
    assert order(None) == ["2", "1", "3"]


def test_repeat_searches_replay_their_own_results_in_order(client, auth_headers, api):
    def ids(params):
        r = client.get(f"/opportunities/search?kinds=expiring_award{params}", headers=auth_headers)
        assert r.status_code == 200, r.text
        return [o["id"] for o in r.json()]

    first = ids("&q=&limit=10")
    n = len(api)
    assert ids("&q=&limit=10") == first
    # A longer page comes from the same fetch and starts the same way.
    longer = ids("&q=&limit=50")
    assert longer[:10] == first and len(longer) == 50
    assert len(api) == n, "a repeat must not call USAspending again"

    ids("&q=radar")
    assert len(api) > n, "a different keyword is a different search"


RADAR = "/opportunities/search?kinds=expiring_award&q="


def test_requests_are_sent_one_at_a_time_and_shared(client, auth_headers, monkeypatch):
    """The Overview asks for the same radar several times at once. A burst of
    parallel requests got this app blocked by USAspending's firewall."""
    busy, overlaps, calls = threading.Lock(), [], []

    def post(url, *, service, json, timeout):
        calls.append(json)
        if not busy.acquire(blocking=False):
            overlaps.append(json)
            return {"results": []}
        time.sleep(0.02)
        busy.release()
        start = datetime.date.fromisoformat(json["last_record_sort_value"])
        return {"results": [_row(start, 1)]}

    monkeypatch.setattr(usaspending, "post_json", post)
    with ThreadPoolExecutor(3) as pool:
        replies = list(pool.map(lambda _: client.get(RADAR, headers=auth_headers), range(3)))
    assert [r.status_code for r in replies] == [200] * 3
    assert len({r.text for r in replies}) == 1
    assert not overlaps
    assert len(calls) == 3, "three page requests must share one search"


def _fail_when(monkeypatch, good, when, detail):
    calls = []

    def post(url, *, service, json, timeout):
        calls.append(json)
        if when(json, len(calls)):
            raise UpstreamError("USAspending.gov", detail)
        return good(url, service=service, json=json, timeout=timeout)

    monkeypatch.setattr(usaspending, "post_json", post)
    return calls


def test_a_refusal_stops_at_once_and_pauses_every_search(client, auth_headers, monkeypatch, api):
    calls = _fail_when(monkeypatch, usaspending.post_json, lambda body, n: True, "HTTP 403")
    for q in ("", "", "zero trust"):
        client.get(RADAR + q, headers=auth_headers)
    assert len(calls) == 1

    opportunities._awards_paused["*"] = time.monotonic() - 1
    client.get(RADAR, headers=auth_headers)
    assert len(calls) == 2, "it must try again once the pause is over"


@pytest.mark.parametrize("detail", ["HTTP 422", "timeout after (5, 20)s"])
def test_one_failed_keyword_pauses_only_itself(client, auth_headers, monkeypatch, api, detail):
    calls = _fail_when(
        monkeypatch, usaspending.post_json, lambda body, n: "keywords" in body["filters"], detail
    )
    client.get(RADAR + "support", headers=auth_headers)
    client.get(RADAR + "support", headers=auth_headers)
    assert len(calls) == 1
    r = client.get(RADAR, headers=auth_headers)
    assert r.status_code == 200 and r.json()
    assert len(calls) == 4, "the radar must still reach USAspending"


def test_a_late_failure_keeps_a_spread_of_what_arrived(client, auth_headers, monkeypatch, api):
    _fail_when(monkeypatch, usaspending.post_json, lambda body, n: n == 8, "HTTP 503")
    real = usaspending._to_summary
    monkeypatch.setattr(
        usaspending, "_to_summary", lambda row, today: {**(s := real(row, today)), "id": f"PART-{s['id']}"}
    )
    url = RADAR + "&expiring_from=0&expiring_to=24&limit=14"
    rows = client.get(url, headers=auth_headers).json()
    assert all(o["id"].startswith("PART-") for o in rows)
    ends = [datetime.date.fromisoformat(o["expiry_date"]) for o in rows]
    assert (max(ends) - min(ends)).days > 500, "not just the last slice read"
    assert {o["current_award_value"] for o in rows} == {3e6}, "the best of each slice"


@pytest.mark.parametrize("raw, codes", [
    ("NAICS 541512", ["541512"]), ("(541512)", ["541512"]), ("236", ["23"]), ("31-33", ["31", "32", "33"]),
])
def test_codes_as_plans_write_them(raw, codes):
    assert usaspending.search_codes({"naics_codes": [raw]}) == codes


def test_a_waiting_search_gives_up_instead_of_queueing(client, auth_headers, monkeypatch, api):
    monkeypatch.setattr(opportunities, "_AWARDS_WAIT_S", 0.05)
    with opportunities._awards_lock:
        client.get(RADAR + "cloud", headers=auth_headers)
    assert not api
    client.get(RADAR + "cloud", headers=auth_headers)
    assert api, "giving up must not pause the search"


def _save_award(id_, **fields):
    db = SessionLocal()
    try:
        row = db.get(Opportunity, id_) or Opportunity(id=id_)
        values = dict(
            title=id_, agency="DoD", kind="expiring_award", naics="541512",
            current_award_value=1e6, expiry_date=datetime.date.today() + datetime.timedelta(days=450),
        )
        for k, v in {**values, **fields}.items():
            setattr(row, k, v)
        db.add(row)
        db.commit()
    finally:
        db.close()


def test_the_fallback_keeps_the_search_rules(client, auth_headers, monkeypatch, api):
    _save_award("FB-GOOD")
    _save_award("FB-FOOD", naics="722310")
    _save_award("FB-SMALL", current_award_value=9000)
    _fail_when(monkeypatch, usaspending.post_json, lambda body, n: True, "HTTP 403")
    ids = {o["id"] for o in client.get(RADAR + "&limit=100", headers=auth_headers).json()}
    assert "FB-GOOD" in ids and not ids & {"FB-FOOD", "FB-SMALL"}


def test_replay_drops_contracts_that_have_ended(client, auth_headers, api):
    first = client.get(RADAR, headers=auth_headers).json()[0]["id"]
    db = SessionLocal()
    try:
        db.get(Opportunity, first).expiry_date = datetime.date.today() - datetime.timedelta(days=1)
        db.commit()
    finally:
        db.close()
    assert first not in {o["id"] for o in client.get(RADAR, headers=auth_headers).json()}

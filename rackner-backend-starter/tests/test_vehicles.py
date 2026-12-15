"""Vehicle labels on recompetes: the parent IDV PIID decoded from the award key.

Rows below are shaped like live `spending_by_award` results (2026-12-15).
No live calls: the search route's USAspending fetch is monkeypatched.
"""

from __future__ import annotations

import datetime

from app.services import usaspending

TODAY = datetime.date(2026, 12, 15)
TASK_ORDER = {
    "Award ID": "0005",
    "Recipient Name": "ACME FEDERAL LLC",
    "Awarding Agency": "Department of Defense",
    "End Date": "2028-03-31",
    "Award Amount": 1250000.0,
    "Description": "IT SUPPORT TASK ORDER",
    "generated_internal_id": "CONT_AWD_0005_9700_W52P1J07D0008_9700",
}
STANDALONE = {**TASK_ORDER, "Award ID": "HT940216C0001",
              "generated_internal_id": "CONT_AWD_HT940216C0001_9700_-NONE-_-NONE-"}


def test_vehicle_piid_decodes_parent_from_award_key():
    assert usaspending.vehicle_piid(TASK_ORDER["generated_internal_id"]) == "W52P1J07D0008"
    assert usaspending.vehicle_piid(STANDALONE["generated_internal_id"]) is None
    for junk in (None, "", "CONT_AWD_HT940216C0001_9700", "ASST_NON_123_456", "CONT_IDV_X_9700"):
        assert usaspending.vehicle_piid(junk) is None


def test_recompete_summary_carries_vehicle_fields():
    s = usaspending._to_summary(TASK_ORDER, TODAY)
    assert s["vehicle_piid"] == "W52P1J07D0008" and s["vehicle_name"] is None
    s = usaspending._to_summary(STANDALONE, TODAY)
    assert s["vehicle_piid"] is None and s["vehicle_name"] is None


def test_vehicle_survives_cache_and_detail(client, auth_headers, monkeypatch):
    summary = usaspending._to_summary(TASK_ORDER, datetime.date.today())
    monkeypatch.setattr(usaspending, "expiring_awards", lambda **kw: [dict(summary)])
    r = client.get(
        "/opportunities/search?kinds=expiring_award&expiring_from=0&expiring_to=60",
        headers=auth_headers,
    )
    assert r.status_code == 200, r.text
    row = next(o for o in r.json() if o["id"] == summary["id"])
    assert row["vehicle_piid"] == "W52P1J07D0008" and row["vehicle_name"] is None

    # Detail reads the cached row: the PIID is re-derived from the id, no column.
    r = client.get(f"/opportunities/{summary['id']}", headers=auth_headers)
    assert r.status_code == 200, r.text
    assert r.json()["vehicle_piid"] == "W52P1J07D0008"
    assert r.json()["vehicle_name"] is None

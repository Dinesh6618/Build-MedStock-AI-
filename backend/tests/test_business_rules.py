"""End-to-end API tests of the business rules in the project brief."""
import io

import pytest

PASSWORD = "MedStock@2026"


def slug(hospital_name: str) -> str:
    return hospital_name.split()[0].lower()


def login(client, email):
    r = client.post("/api/auth/login", json={"email": email, "password": PASSWORD})
    assert r.status_code == 200, r.text
    return {"Authorization": "Bearer " + r.json()["access_token"]}


def stock_row(client, h, hospital_id, medicine_id):
    rows = client.get("/api/inventory/stock", headers=h, params={"hospital_id": hospital_id}).json()["items"]
    return next(r for r in rows if r["medicine_id"] == medicine_id)


# ------------------------------------------------------------------ auth / RBAC ---
def test_login_failure_and_demo_accounts(client):
    assert client.post("/api/auth/login", json={"email": "superadmin@medstock.demo", "password": "wrong"}).status_code == 401
    assert client.get("/api/hospitals").status_code == 401
    accounts = client.get("/api/auth/demo-accounts").json()
    assert accounts["demo_mode"] and {a["role"] for a in accounts["accounts"]} == {
        "SUPER_ADMIN", "HOSPITAL_ADMIN", "INVENTORY_MANAGER"}


def test_hospital_users_only_see_their_own_inventory(client, adyar_mgr, super_h):
    me = client.get("/api/auth/me", headers=adyar_mgr).json()
    preds = client.get("/api/predictions", headers=adyar_mgr).json()["items"]
    assert preds and {p["hospital_id"] for p in preds} == {me["hospital_id"]}
    other = 2 if me["hospital_id"] != 2 else 3
    assert client.get("/api/inventory/batches", headers=adyar_mgr, params={"hospital_id": other}).status_code == 403
    assert client.get(f"/api/predictions/{other}/1", headers=adyar_mgr).status_code == 403
    detail = client.get(f"/api/hospitals/{other}", headers=adyar_mgr).json()
    assert detail["inventory"] == [] and detail["stats"] is None      # directory info only
    assert client.get("/api/dashboard", headers=adyar_mgr).json()["scope"] == "HOSPITAL"
    assert client.get("/api/dashboard", headers=super_h).json()["scope"] == "NETWORK"


def test_role_permissions(client, adyar_mgr, adyar_admin, super_h):
    body = {"name": "Test Clinic", "latitude": 13.0, "longitude": 80.2}
    assert client.post("/api/hospitals", headers=adyar_mgr, json=body).status_code == 403
    assert client.post("/api/hospitals", headers=adyar_admin, json=body).status_code == 403
    assert client.get("/api/users", headers=adyar_admin).status_code == 403
    assert client.put("/api/settings", headers=adyar_admin, json={"values": {"safety_days": 4}}).status_code == 403
    r = client.post("/api/hospitals", headers=super_h, json=body)
    assert r.status_code == 201 and r.json()["is_simulated"] is False
    assert client.post("/api/hospitals", headers=super_h, json=body).status_code == 409   # duplicate name


# --------------------------------------------------------------- inventory rules ---
def test_inventory_can_never_go_negative(client, adyar_mgr):
    me = client.get("/api/auth/me", headers=adyar_mgr).json()
    batches = client.get("/api/inventory/batches", headers=adyar_mgr, params={"status": "ACTIVE", "limit": 5}).json()["items"]
    b = batches[0]
    r = client.post(f"/api/inventory/batches/{b['id']}/adjust", headers=adyar_mgr,
                    json={"action": "WRITE_OFF", "quantity": b["quantity"] + 1, "reason": "test"})
    assert r.status_code == 422 and "only" in r.json()["detail"]
    r = client.post("/api/inventory/consumption", headers=adyar_mgr,
                    json={"hospital_id": me["hospital_id"], "medicine_id": b["medicine_id"], "quantity": 999_999})
    assert r.status_code == 422 and "negative" in r.json()["detail"]
    r = client.post(f"/api/inventory/batches/{b['id']}/adjust", headers=adyar_mgr,
                    json={"action": "ADJUST", "quantity": 5, "reason": ""})
    assert r.status_code == 422                                         # reason mandatory


def test_add_batch_validation_and_audit(client, adyar_mgr):
    me = client.get("/api/auth/me", headers=adyar_mgr).json()
    meds = client.get("/api/medicines", headers=adyar_mgr).json()
    base = {"hospital_id": me["hospital_id"], "medicine_id": meds[0]["id"], "batch_number": "TEST-001", "quantity": 50,
            "expiry_date": "2099-01-01", "unit_price": 10}
    assert client.post("/api/inventory/batches", headers=adyar_mgr, json={**base, "expiry_date": "2020-01-01"}).status_code == 422
    assert client.post("/api/inventory/batches", headers=adyar_mgr,
                       json={**base, "manufacturing_date": "2100-01-01"}).status_code == 422
    assert client.post("/api/inventory/batches", headers=adyar_mgr, json={**base, "quantity": -3}).status_code == 422
    r = client.post("/api/inventory/batches", headers=adyar_mgr, json=base)
    assert r.status_code == 201
    assert client.post("/api/inventory/batches", headers=adyar_mgr, json=base).status_code == 409
    mv = client.get("/api/inventory/movements", headers=adyar_mgr,
                    params={"batch_id": r.json()["id"]}).json()["items"]
    assert mv and mv[0]["quantity_change"] == 50 and mv[0]["balance_after"] == 50     # ledger entry written
    assert client.post(f"/api/inventory/batches/{r.json()['id']}/deactivate", headers=adyar_mgr,
                       json={"reason": "test removal"}).status_code == 200
    other = 3 if me["hospital_id"] != 3 else 4
    assert client.post("/api/inventory/batches", headers=adyar_mgr, json={**base, "hospital_id": other}).status_code == 403


def test_csv_import_reports_row_errors(client, adyar_mgr):
    me = client.get("/api/auth/me", headers=adyar_mgr).json()
    csv = ("medicine_name,batch_number,quantity,expiry_date,unit_price\n"
           "Cetirizine 10 mg,IMP-GOOD-1,40,2099-06-01,1.5\n"
           "Cetirizine 10 mg,IMP-BAD-2,-4,2099-06-01,1.5\n"
           "Cetirizine 10 mg,IMP-OLD-3,10,2001-01-01,1.5\n"
           "Unknown Drug,IMP-NEW-4,10,2099-06-01,1.5\n")
    r = client.post("/api/inventory/import", headers=adyar_mgr, params={"hospital_id": me["hospital_id"]},
                    files={"file": ("x.csv", io.BytesIO(csv.encode()), "text/csv")})
    assert r.status_code == 200
    body = r.json()
    assert body["created"] == 1 and body["skipped"] == 3
    assert {e["row"] for e in body["errors"]} == {3, 4, 5}


# ---------------------------------------------------------------- AI modules ---
def test_flagship_shortage_is_predicted_and_explained(client, super_h):
    preds = client.get("/api/predictions", headers=super_h, params={"risk": "CRITICAL"}).json()
    names = {(p["hospital_name"], p["medicine_name"]) for p in preds["items"]}
    assert ("Adyar Community Hospital", "Paracetamol 500 mg") in names
    p = next(p for p in preds["items"] if p["hospital_name"].startswith("Adyar") and p["medicine_name"].startswith("Paracetamol"))
    assert p["usable_stock"] == 5 and p["days_remaining"] == pytest.approx(5 / p["avg_daily_consumption"], abs=0.1)
    assert p["stockout_date"] is not None and p["reorder_point"] > 0
    assert p["model"]["history_days"] >= 60 and not p["model"]["is_fallback"]
    detail = client.get(f"/api/predictions/{p['hospital_id']}/{p['medicine_id']}", headers=super_h).json()
    assert len(detail["forecast"]) == 30 and len(detail["projection"]) == 61 and detail["limitations"]
    expl = client.get("/api/assistant/explain", headers=super_h,
                      params={"hospital_id": p["hospital_id"], "medicine_id": p["medicine_id"]}).json()
    text = " ".join(s["text"] for s in expl["sections"])
    assert "Adyar Community Hospital" in text and "5 units" in text and "SIMULATED" in " ".join(expl["caveats"])


def test_insufficient_history_is_labelled_fallback(client, super_h):
    items = client.get("/api/predictions", headers=super_h).json()["items"]
    fb = [i for i in items if i["model"]["is_fallback"]]
    assert len(fb) >= 3 and all("FALLBACK" in i["model"]["label"].upper() for i in fb)
    assert all(i["model"]["confidence"] in ("LOW", "VERY_LOW") for i in fb)


def test_expired_stock_is_never_recommended_or_allocated(client, super_h):
    exp = client.get("/api/expiry", headers=super_h).json()
    assert exp["summary"]["expired"]["batches"] >= 3
    expired_batches = {r["batch_number"] for r in exp["items"] if r["bucket"] == "EXPIRED"}
    for r in exp["items"]:
        if r["bucket"] == "EXPIRED":
            assert r["can_redistribute"] is False and "NOT" in r["action"]
    recs = client.get("/api/redistribution/recommendations", headers=super_h).json()["items"]
    assert recs
    for rec in recs:
        for a in rec["allocations"]:
            assert a["days_to_expiry"] >= 0 and a["days_left_on_arrival"] >= 1
            assert a["batch_number"] not in expired_batches


def test_recommendations_respect_source_minimum_stock(client, super_h):
    for rec in client.get("/api/redistribution/recommendations", headers=super_h).json()["items"]:
        s = rec["source"]
        assert rec["suggested_quantity"] <= s["transferable_quantity"] or rec["trigger"] == "EXPIRY_PREVENTION"
        assert s["stock_after_transfer"] >= min(s["min_stock"], s["available_quantity"]) or rec["trigger"] == "EXPIRY_PREVENTION"
        assert rec["distance_km"] <= 120 and rec["reason"] and all("passed" in c for c in rec["checks"])


def test_procurement_avoids_duplicates(client, super_h):
    recs = client.get("/api/procurement/recommendations", headers=super_h).json()["items"]
    assert recs and all(r["recommended_quantity"] >= 0 for r in recs)
    assert any(r["redistribution_potential"] > 0 for r in recs)       # reduced by redistribution
    # Omeprazole at Porur already has a pending PO -> no second recommendation
    assert not [r for r in recs if r["hospital_name"].startswith("Porur") and r["medicine_name"].startswith("Omeprazole")]
    r = client.post("/api/procurement/orders", headers=super_h,
                    json={"hospital_id": 4, "medicine_id": 11, "quantity": 50})
    assert r.status_code == 409 and "already open" in r.json()["detail"]


# ---------------------------------------------------------------- transfers ---
def test_transfer_lifecycle_moves_stock_only_after_dispatch_and_receipt(client, super_h):
    recs = client.get("/api/redistribution/recommendations", headers=super_h, params={"trigger": "SHORTAGE"}).json()["items"]
    rec = next(r for r in recs if r["destination"]["name"].startswith("Adyar") and r["medicine"]["name"].startswith("Paracetamol"))
    src, dst, med = rec["source"]["id"], rec["destination"]["id"], rec["medicine"]["id"]
    qty = rec["suggested_quantity"]
    before_src, before_dst = stock_row(client, super_h, src, med), stock_row(client, super_h, dst, med)

    dst_mgr = login(client, f"manager.{slug(rec['destination']['name'])}@medstock.demo")
    src_admin = login(client, f"admin.{slug(rec['source']['name'])}@medstock.demo")
    src_mgr = login(client, f"manager.{slug(rec['source']['name'])}@medstock.demo")

    # business rule: never more than the safe transferable quantity
    over = client.post("/api/transfers", headers=dst_mgr, json={
        "source_hospital_id": src, "destination_hospital_id": dst, "medicine_id": med,
        "quantity": rec["source"]["transferable_quantity"] + 500, "origin": "AI_RECOMMENDATION"})
    assert over.status_code == 422 and "exceeds the safe transferable quantity" in over.json()["detail"]

    created = client.post("/api/transfers", headers=dst_mgr, json={
        "source_hospital_id": src, "destination_hospital_id": dst, "medicine_id": med, "quantity": qty,
        "origin": "AI_RECOMMENDATION", "recommendation_id": rec["id"]})
    assert created.status_code == 201, created.text
    t = created.json()
    assert t["status"] == "PENDING" and t["reason"]
    # duplicate requests are refused
    dup = client.post("/api/transfers", headers=dst_mgr, json={
        "source_hospital_id": src, "destination_hospital_id": dst, "medicine_id": med, "quantity": 1})
    assert dup.status_code == 422 and "already open" in dup.json()["detail"]
    # a PENDING proposal does not touch inventory
    assert stock_row(client, super_h, src, med)["on_hand"] == before_src["on_hand"]

    # the requester cannot approve their own request / inventory manager cannot approve at all
    assert client.post(f"/api/transfers/{t['id']}/approve", headers=dst_mgr, json={}).status_code == 403
    assert client.post(f"/api/transfers/{t['id']}/approve", headers=src_mgr, json={}).status_code == 403
    # cannot skip states
    assert client.post(f"/api/transfers/{t['id']}/dispatch", headers=src_mgr).status_code == 409
    assert client.post(f"/api/transfers/{t['id']}/receive", headers=dst_mgr).status_code == 409

    ap = client.post(f"/api/transfers/{t['id']}/approve", headers=src_admin, json={})
    assert ap.status_code == 200 and ap.json()["status"] == "APPROVED"
    mid = stock_row(client, super_h, src, med)
    assert mid["on_hand"] == before_src["on_hand"] and mid["reserved"] == qty      # reserved, not moved
    assert stock_row(client, super_h, dst, med)["on_hand"] == before_dst["on_hand"]

    dp = client.post(f"/api/transfers/{t['id']}/dispatch", headers=src_mgr)
    assert dp.status_code == 200 and dp.json()["status"] == "DISPATCHED"
    after_dispatch = stock_row(client, super_h, src, med)
    assert after_dispatch["on_hand"] == before_src["on_hand"] - qty and after_dispatch["reserved"] == 0
    assert stock_row(client, super_h, dst, med)["on_hand"] == before_dst["on_hand"]   # still in transit

    rc = client.post(f"/api/transfers/{t['id']}/receive", headers=dst_mgr)
    assert rc.status_code == 200 and rc.json()["status"] == "RECEIVED"
    assert stock_row(client, super_h, dst, med)["on_hand"] == before_dst["on_hand"] + qty
    ledger = client.get("/api/inventory/movements", headers=super_h, params={"hospital_id": src, "medicine_id": med,
                                                                              "movement_type": "TRANSFER_OUT"}).json()["items"]
    moved = [m for m in ledger if m["reference"] == t["reference"]]       # one ledger row per FEFO batch
    assert moved and sum(m["quantity_change"] for m in moved) == -qty


def test_rejection_releases_reservation(client, super_h):
    recs = client.get("/api/redistribution/recommendations", headers=super_h, params={"trigger": "SHORTAGE"}).json()["items"]
    rec = recs[0]
    src, dst, med = rec["source"]["id"], rec["destination"]["id"], rec["medicine"]["id"]
    before = stock_row(client, super_h, src, med)
    t = client.post("/api/transfers", headers=super_h, json={
        "source_hospital_id": src, "destination_hospital_id": dst, "medicine_id": med,
        "quantity": rec["suggested_quantity"], "origin": "AI_RECOMMENDATION"})
    assert t.status_code == 201, t.text
    tid = t.json()["id"]
    assert client.post(f"/api/transfers/{tid}/approve", headers=super_h, json={}).json()["status"] == "APPROVED"
    assert stock_row(client, super_h, src, med)["reserved"] == before["reserved"] + rec["suggested_quantity"]
    rj = client.post(f"/api/transfers/{tid}/reject", headers=super_h, json={"reason": "Changed plans"})
    assert rj.status_code == 200 and rj.json()["status"] == "REJECTED"
    after = stock_row(client, super_h, src, med)
    assert after["reserved"] == before["reserved"] and after["on_hand"] == before["on_hand"]
    assert client.post(f"/api/transfers/{tid}/approve", headers=super_h, json={}).status_code == 409   # terminal


# ------------------------------------------------------------------- reports etc ---
def test_reports_and_csv_export(client, super_h):
    for rtype in ("availability", "consumption", "stockout", "expiry", "redistribution", "procurement"):
        j = client.get(f"/api/reports/{rtype}", headers=super_h).json()
        assert j["columns"] and j["disclaimer"] and "SIMULATED" in j["disclaimer"]
        c = client.get(f"/api/reports/{rtype}", headers=super_h, params={"format": "csv"})
        assert c.status_code == 200 and c.headers["content-type"].startswith("text/csv")
        assert "SIMULATED" in c.text.splitlines()[2] and c.text.count("\n") > 3


def test_notifications_cover_required_alert_types(client, super_h):
    types = {n["type"] for n in client.get("/api/notifications", headers=super_h).json()["items"]}
    assert {"CRITICAL_SHORTAGE", "PREDICTED_STOCKOUT", "EXPIRING_MEDICINE", "TRANSFER_PROPOSED", "TRANSFER_APPROVED",
            "PROCUREMENT_REQUIRED"} <= types
    n = client.get("/api/notifications", headers=super_h, params={"unread_only": True}).json()["items"][0]
    assert client.post(f"/api/notifications/{n['id']}/read", headers=super_h).json()["is_read"] is True


def test_assistant_answers_from_data_only(client, adyar_admin):
    r = client.post("/api/assistant/ask", headers=adyar_admin, json={"question": "Why will paracetamol run out?"}).json()
    assert r["kind"] == "explanation" and r["hospital"]["name"].startswith("Adyar")
    r2 = client.post("/api/assistant/ask", headers=adyar_admin,
                     json={"question": "why is amoxicillin short at Porur hospital"}).json()
    assert r2["hospital"]["name"].startswith("Adyar") and r2["notes"]          # scoped to own hospital, with a note
    r3 = client.post("/api/assistant/ask", headers=adyar_admin, json={"question": "tell me about unicorn dust"}).json()
    assert r3["kind"] == "overview"                                            # nothing fabricated for unknown terms

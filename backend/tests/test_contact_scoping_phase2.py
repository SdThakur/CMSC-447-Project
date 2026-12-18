"""Phase 2: contact details and invitation tokens are scoped (B6)."""
from app.database import execute_write


def _invite_pending_user():
    execute_write(
        "UPDATE users SET invitation_token='secret-invite-token', phone='+1 410 555 0199' "
        "WHERE id='00000000-0000-0000-0000-000000009903'"
    )


def test_team_list_never_includes_invitation_tokens(client, admin_headers, sub_headers):
    _invite_pending_user()
    for headers in (admin_headers, sub_headers):
        members = client.get("/api/team", headers=headers).json()
        assert members and all("invitation_token" not in m for m in members)


def test_subcontractor_sees_no_email_or_phone(client, sub_headers):
    _invite_pending_user()
    for path in ("/api/team", "/api/users"):
        rows = client.get(path, headers=sub_headers).json()
        others = [r for r in rows if r["id"] != "00000000-0000-0000-0000-000000009902"]
        assert others and all("email" not in r and "phone" not in r for r in others), path


def test_subcontractor_still_sees_own_email(client, sub_headers):
    me = client.get("/api/users/00000000-0000-0000-0000-000000009902", headers=sub_headers).json()
    assert me["email"] == "testsub@ci.test"


def test_admin_sees_contact_details(client, admin_headers):
    _invite_pending_user()
    team = {m["id"]: m for m in client.get("/api/team", headers=admin_headers).json()}
    gc = team["00000000-0000-0000-0000-000000009903"]
    assert gc["email"] == "testgc@ci.test"
    assert gc["phone"] == "+1 410 555 0199"

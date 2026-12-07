"""Phase 6 tests: iPhone 17 PWA touch icons, network config, SSE remote bus, and Apple Shortcuts APIs."""

from __future__ import annotations

import asyncio
import io
import json
import re

import httpx
import pytest
from fastapi.testclient import TestClient
from PIL import Image

from studywhisper.config import EXPORTS_DIR, load_credentials, save_credentials
from studywhisper.ios_shortcuts import remote_hub
from studywhisper.samples import MULTI_QUESTION_SET_SAMPLE
from studywhisper.server import app


@pytest.fixture(scope="module")
def client():
    with TestClient(app) as c:
        yield c


def test_pwa_png_touch_icons_and_sw_route(client: TestClient):
    """Dynamic Pillow touch icons render crisp RGB PNGs at 180, 192, and 512px."""
    r180 = client.get("/apple-touch-icon.png")
    assert r180.status_code == 200
    assert r180.headers["content-type"] == "image/png"
    assert r180.content[:4] == b"\x89PNG"
    with Image.open(io.BytesIO(r180.content)) as im:
        assert im.size == (180, 180)
        assert im.mode == "RGB"

    for size in (180, 192, 512):
        res = client.get(f"/icons/icon-{size}.png")
        assert res.status_code == 200
        assert res.headers["content-type"] == "image/png"
        with Image.open(io.BytesIO(res.content)) as im:
            assert im.size == (size, size)

    # Invalid icon sizes cleanly return 404
    assert client.get("/icons/icon-256.png").status_code == 404

    # /sw.js serves with Service-Worker-Allowed header when present, or graceful 404 if absent
    sw = client.get("/sw.js")
    assert sw.status_code in (200, 404)
    if sw.status_code == 200:
        assert "javascript" in sw.headers["content-type"]
        assert sw.headers.get("service-worker-allowed") == "/"


def test_network_config_health_and_qr_override(client: TestClient):
    """GET/POST /api/network/config updates effective_phone_url across health, QR, and recipes."""
    original_url = load_credentials().public_base_url
    try:
        initial = client.get("/api/network/config")
        assert initial.status_code == 200
        init_body = initial.json()
        assert init_body["lan_url"].startswith("http://")
        assert "effective_phone_url" in init_body

        custom_in = "https://studywhisper.tailnet.ts.net/"
        updated = client.post("/api/network/config", json={"public_base_url": custom_in})
        assert updated.status_code == 200
        upd_body = updated.json()
        assert upd_body["public_base_url"] == "https://studywhisper.tailnet.ts.net"
        assert upd_body["effective_phone_url"] == "https://studywhisper.tailnet.ts.net"

        health = client.get("/api/health").json()
        assert health["phone_url"] == "https://studywhisper.tailnet.ts.net"

        qr = client.get("/api/network/qr")
        assert qr.status_code == 200
        assert qr.headers["content-type"] == "image/png"
        assert qr.content[:4] == b"\x89PNG"

        recipes = client.get("/api/ios/recipes").json()
        assert recipes["base_url"] == "https://studywhisper.tailnet.ts.net"
        assert len(recipes["recipes"]) == 6
        assert all(r["url"].startswith("https://studywhisper.tailnet.ts.net") for r in recipes["recipes"])

        # Clearing public_base_url reverts cleanly to local LAN URL
        cleared = client.post("/api/network/config", json={"public_base_url": ""}).json()
        assert cleared["public_base_url"] == ""
        assert cleared["effective_phone_url"] == cleared["lan_url"]
    finally:
        save_credentials({"public_base_url": original_url})


def test_ios_recipes_structure(client: TestClient):
    resp = client.get("/api/ios/recipes")
    assert resp.status_code == 200
    data = resp.json()
    assert data["base_url"].startswith("http")
    recipes = data["recipes"]
    assert len(recipes) == 6
    ids = [r["id"] for r in recipes]
    assert ids == [
        "launch_choose_note",
        "add_note_share",
        "action_button_toggle",
        "quick_jump_question",
        "repeat_and_speed",
        "direct_mp3_export",
    ]
    for r in recipes:
        assert r["title"]
        assert r["method"] in ("GET", "POST")
        assert r["url"].startswith(data["base_url"])
        assert len(r["steps"]) == 3
    testable_actions = [r["test_action"] for r in recipes if r["testable"]]
    assert set(testable_actions) == {"toggle", "jump", "repeat"}


def test_ios_notes_add_json_and_plain_text_plus_menus(client: TestClient):
    """POST /api/ios/notes/add supports both JSON and raw text/plain Share Sheet bodies, reflected in menus."""
    created_ids: list[str] = []
    sub_q = remote_hub.subscribe()
    try:
        # 1. JSON payload with auto_load=True (should also publish load_note to SSE hub)
        json_text = """Q1. What is Market Positioning? [3 Marks]
Ans: Positioning creates a clear image of a brand in target customers' minds.

प्रश्न २: बजार मिश्रण (Marketing Mix) भन्नाले के बुझिन्छ? [४ अङ्क]
उत्तर: यो वस्तु, मूल्य, स्थान र प्रवर्द्धनको संयोजन हो।"""
        r_json = client.post(
            "/api/ios/notes/add",
            json={"title": "Phase6 JSON Shortcut Note", "text": json_text, "auto_load": True},
        )
        assert r_json.status_code == 200
        j_data = r_json.json()
        assert j_data["ok"] is True
        assert j_data["title"] == "Phase6 JSON Shortcut Note"
        assert j_data["total_questions"] == 2
        assert j_data["question_labels"] == ["Q1", "प्रश्न २"]
        assert j_data["id"] in j_data["launch_url"]
        assert "spoken_confirmation" in j_data and j_data["spoken_confirmation"]
        created_ids.append(j_data["id"])

        # Verify SSE subscriber received load_note command
        ev = sub_q.get_nowait()
        assert ev["action"] == "load_note"
        assert ev["payload"]["note_id"] == j_data["id"]

        # 2. Raw text/plain payload (simulating iPhone Share Sheet / Clipboard with auto-generated title)
        plain_text = """Q1. What is Branding?
Ans: Branding distinguishes a firm's product through a memorable name or symbol.

Q2. What is Packaging?
Ans: Packaging protects the product and communicates value."""
        r_plain = client.post(
            "/api/ios/notes/add",
            content=plain_text.encode("utf-8"),
            headers={"Content-Type": "text/plain; charset=utf-8"},
        )
        assert r_plain.status_code == 200
        p_data = r_plain.json()
        assert p_data["ok"] is True
        assert p_data["language"] == "en"
        assert p_data["total_questions"] == 2
        assert "Q1" in p_data["title"]
        assert "Branding" in p_data["title"]
        created_ids.append(p_data["id"])

        # 3. Verify GET /api/ios/library/menu includes both notes with menu_map & launch_url
        menu_resp = client.get("/api/ios/library/menu")
        assert menu_resp.status_code == 200
        menu = menu_resp.json()
        assert menu["count"] >= 2
        assert j_data["id"] in menu["menu_map"].values()
        assert p_data["id"] in menu["menu_map"].values()
        j_item = next(it for it in menu["items"] if it["id"] == j_data["id"])
        assert j_item["total_questions"] == 2
        assert j_data["id"] in j_item["launch_url"]

        # 4. Verify GET /api/ios/library/{id}/questions returns QuestionEntries + question_map
        q_resp = client.get(f"/api/ios/library/{j_data['id']}/questions")
        assert q_resp.status_code == 200
        q_data = q_resp.json()
        assert q_data["note_id"] == j_data["id"]
        assert q_data["total_questions"] == 2
        assert len(q_data["questions"]) == 2
        assert list(q_data["question_map"].values()) == ["1", "2"]

        assert client.get("/api/ios/library/nonexistent_note_xyz/questions").status_code == 404
    finally:
        remote_hub.unsubscribe(sub_q)
        for nid in created_ids:
            client.delete(f"/api/library/{nid}")


def test_remote_state_and_ios_status(client: TestClient):
    """POST /api/remote/state updates both GET /api/remote/state and GET /api/ios/status."""
    try:
        upd = client.post(
            "/api/remote/state",
            json={
                "playing": True,
                "waiting_for_tap": False,
                "note_id": "starter_en_mis",
                "note_title": "15-Q Marketing Set",
                "current_question_label": "Q11",
                "current_question_num": "11",
                "total_questions": 15,
                "event_index": 42,
                "total_events": 180,
                "writing_speed": 1.1,
                "advance_mode": "auto",
            },
        )
        assert upd.status_code == 200
        assert upd.json()["ok"] is True

        st1 = client.get("/api/remote/state").json()
        st2 = client.get("/api/ios/status").json()
        assert st1 == st2
        assert st1["playing"] is True
        assert st1["current_question_label"] == "Q11"
        assert st1["total_questions"] == 15
        assert "Question 11 of 15, playing" in st1["spoken_summary"]
        assert "connected_clients" in st1
    finally:
        client.post(
            "/api/remote/state",
            json={
                "playing": False,
                "waiting_for_tap": False,
                "current_question_label": "",
                "current_question_num": "",
                "total_questions": 0,
            },
        )


def test_remote_command_bus_post_and_ios_get_triggers(client: TestClient):
    """RemoteCommandHub delivers both POST /api/remote/command and GET /api/ios/cmd/{action} live."""
    sub_q = remote_hub.subscribe()
    try:
        # 1. GET /api/ios/cmd/jump?q=6
        r_jump = client.get("/api/ios/cmd/jump?q=6")
        assert r_jump.status_code == 200
        d_jump = r_jump.json()
        assert d_jump["ok"] is True
        assert d_jump["action"] == "jump"
        assert d_jump["delivered_to"] >= 1
        assert "Question 6" in d_jump["spoken_confirmation"]

        ev1 = sub_q.get_nowait()
        assert ev1["action"] == "jump"
        assert ev1["payload"] == {"q": "6"}

        # 2. POST /api/remote/command (speed + start)
        r_speed = client.post("/api/remote/command", json={"action": "speed", "delta": -0.1})
        assert r_speed.status_code == 200
        assert r_speed.json()["delivered_to"] >= 1
        ev2 = sub_q.get_nowait()
        assert ev2["action"] == "speed"
        assert ev2["payload"] == {"delta": -0.1}

        # 3. GET /api/ios/cmd/start with Shortcut query params
        r_start = client.get(
            "/api/ios/cmd/start?sample=multi_question_set&mode=custom&queue=5,7,13&blind=1"
        )
        assert r_start.status_code == 200
        ev3 = sub_q.get_nowait()
        assert ev3["action"] == "start"
        assert ev3["payload"] == {
            "sample": "multi_question_set",
            "mode": "custom",
            "expression": "5,7,13",
            "blind": True,
        }

        # 4. Unsupported action cleanly returns 400
        assert client.post("/api/remote/command", json={"action": "explode"}).status_code == 400
        assert client.get("/api/ios/cmd/nonexistent_action").status_code == 400
    finally:
        remote_hub.unsubscribe(sub_q)


@pytest.mark.asyncio
async def test_live_sse_stream_receives_published_commands():
    """Real ASGI GET /api/remote/stream emits ': connected', delivers live SSE JSON frames, and cleans up."""
    sent_messages: list[dict] = []
    got_connected = asyncio.Event()
    got_data = asyncio.Event()
    disconnect_ev = asyncio.Event()

    scope = {
        "type": "http",
        "asgi": {"version": "3.0"},
        "http_version": "1.1",
        "method": "GET",
        "scheme": "http",
        "path": "/api/remote/stream",
        "raw_path": b"/api/remote/stream",
        "query_string": b"",
        "headers": [],
        "client": ("127.0.0.1", 50000),
        "server": ("127.0.0.1", 8765),
    }

    async def receive():
        await disconnect_ev.wait()
        return {"type": "http.disconnect"}

    async def send(msg):
        sent_messages.append(msg)
        if msg["type"] == "http.response.body":
            body = msg.get("body", b"")
            if b": connected" in body:
                got_connected.set()
            if b"data: " in body:
                got_data.set()

    stream_task = asyncio.create_task(app(scope, receive, send))
    try:
        await asyncio.wait_for(got_connected.wait(), timeout=3.0)
        assert remote_hub.connected_clients >= 1

        # Trigger live jump command over HTTP while SSE stream is open
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://testserver"
        ) as ac:
            cmd_http = await ac.get("/api/ios/cmd/jump?q=6")
            assert cmd_http.status_code == 200
            cmd_res = cmd_http.json()
            assert cmd_res["ok"] is True
            assert cmd_res["delivered_to"] >= 1

        await asyncio.wait_for(got_data.wait(), timeout=3.0)
    finally:
        disconnect_ev.set()
        try:
            await asyncio.wait_for(stream_task, timeout=2.0)
        except (asyncio.TimeoutError, asyncio.CancelledError):
            stream_task.cancel()
            try:
                await stream_task
            except asyncio.CancelledError:
                pass

    start_msg = next(m for m in sent_messages if m["type"] == "http.response.start")
    assert start_msg["status"] == 200
    headers_dict = {k.decode().lower(): v.decode() for k, v in start_msg["headers"]}
    assert "text/event-stream" in headers_dict["content-type"]

    data_chunks = [
        m["body"].decode("utf-8")
        for m in sent_messages
        if m["type"] == "http.response.body" and b"data: " in m.get("body", b"")
    ]
    assert len(data_chunks) == 1
    data_line = next(ln for ln in data_chunks[0].splitlines() if ln.startswith("data: "))
    payload = json.loads(data_line[len("data: ") :])
    assert payload["action"] == "jump"
    assert payload["payload"] == {"q": "6"}
    assert payload["id"].startswith("cmd_")
    assert remote_hub.connected_clients == 0


def test_ios_direct_mp3_export_subset(client: TestClient):
    """POST /api/ios/export/mp3 synchronously streams a real mastered MP3 for a custom subset."""
    resp = client.post(
        "/api/ios/export/mp3",
        json={
            "text": MULTI_QUESTION_SET_SAMPLE,
            "title": "Phase6_iPhone_Subset_Q5_Q13",
            "mode": "custom",
            "expression": "5, 13",
            "writing_speed_multiplier": 1.1,
            "bitrate": "96k",
            "study_mode": "direct_chunk",
            "soft_auto_repeat": False,
        },
    )
    assert resp.status_code == 200
    assert resp.headers["content-type"] == "audio/mpeg"
    assert resp.headers.get("x-studywhisper-questions") == "2"
    assert len(resp.content) > 30_000

    # Clean up generated MP3 so data/exports stays spotless
    cd = resp.headers.get("content-disposition", "")
    m = re.search(r'filename="([^"]+)"', cd)
    if m:
        (EXPORTS_DIR / m.group(1)).unlink(missing_ok=True)

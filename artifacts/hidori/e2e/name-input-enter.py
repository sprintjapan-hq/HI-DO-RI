"""名前欄の Enter で回答が送信されないことを WebKit / Chromium で確かめる（POST はモックし、本番へは送らない）。

使い方: pip install playwright && playwright install webkit chromium
        BASE_URL=http://localhost:5173 POLL_PATH=/p/<shareId> python3 e2e/name-input-enter.py
Safari は IME の変換確定の Enter でも keydown を isComposing=false で送るため、
compositionend の直後に Enter を押す順番を再現している。
"""
import os, sys
from playwright.sync_api import sync_playwright

URL = os.environ.get("BASE_URL", "http://localhost:5173") + os.environ.get("POLL_PATH", "/p/example")
failed = False

with sync_playwright() as p:
    for name, device in [("webkit", "iPhone 15"), ("webkit", None), ("chromium", None)]:
        browser = getattr(p, name).launch()
        ctx = browser.new_context(**(p.devices[device] if device else {}))
        page = ctx.new_page()
        posts = []

        def handle(route):
            req = route.request
            if req.method == "POST" and "/responses" in req.url:
                posts.append(req.post_data)
                route.fulfill(status=201, json={"id": 1, "name": "x", "answers": ["yes"], "comment": None, "createdAt": "2026-01-01T00:00:00Z"})
            elif req.method != "GET":
                route.abort()
            else:
                route.continue_()

        ctx.route("**/api/**", handle)
        page.goto(URL)
        page.wait_for_selector("[data-testid=input-response-name]")
        page.wait_for_timeout(1500)
        name_input = page.locator("[data-testid=input-response-name]")
        name_input.click()
        name_input.evaluate("e => e.dispatchEvent(new CompositionEvent('compositionstart'))")
        page.keyboard.insert_text("湯川")
        name_input.evaluate("e => e.dispatchEvent(new CompositionEvent('compositionend', {data: '湯川'}))")
        page.keyboard.press("Enter")
        page.wait_for_timeout(500)
        kept = name_input.input_value() == "湯川" and not posts
        page.locator("form button[type=submit]").last.click()
        page.wait_for_timeout(500)
        button_ok = len(posts) == 1
        print(name, device or "desktop", "Enterで送信されない:", kept, "/ ボタンで送信できる:", button_ok)
        failed = failed or not (kept and button_ok)
        browser.close()

sys.exit(1 if failed else 0)

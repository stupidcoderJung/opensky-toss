"""Offline renderer smoke with a disposable Chrome profile and fake IPC."""
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1] / "app"
MOCK = """
(() => {
 const state = {tablet:true, platform:"linux",locale:"ko",voice:false,
   languages:[],language:"ko",configured:false,shortcutKeys:[],permissions:{screen:"test",input:"help"}};
 window.events=[];
 window.sky = {
   home(){events.push(["home"])},
   on(name,fn){if(name==="ui") window.receive=fn},
   send(...a){events.push(a)},
   async invoke(n,a,v){
     if(n==="settings")return state;
     if(a==="begin")return {toss:true};
     if(a==="checkWhisper")return false;
     if(n==="set" && a==="voice" && v===false)return state;
     if(a==="finish"){events.push(["finish"]);return}
     throw Error("Unexpected IPC");
   }
 };
})();
"""

with sync_playwright() as engine:
    browser = engine.chromium.launch(channel="chrome", headless=True,
                                     chromium_sandbox=True, env={"PATH": "/bin:/usr/bin"})
    errors = []
    def open_page(name):
        page = browser.new_page(viewport={"width":800, "height":1280},
                                offline=True, has_touch=True)
        page.set_default_timeout(3000)
        page.on("pageerror", lambda err: errors.append(str(err)))
        page.add_init_script(MOCK)
        page.goto((ROOT / (name + ".html")).as_uri()+"?tablet=1")
        return page

    for method in ["touch", "keys"]:
        p = open_page("setup")
        for number in range(2,10):
            key = f"F{number}"
            btn = p.locator(f'[aria-keyshortcuts="{key}"]')
            btn.wait_for()
            assert btn.is_enabled()
            rect = btn.bounding_box()
            assert rect["height"] >= 64 and rect["y"]+rect["height"] <= 1281
            if method == "touch":
                btn.tap()
            else:
                p.keyboard.press(key)
        assert p.evaluate('events.at(-1)') == ["finish"]
        p.tap(".homeKey")
        assert p.evaluate("events.at(-1)") == ["home"]
        p.close()
        print("setup", method, "OK")
    p = open_page("bar")
    p.tap("#prompt")
    for letter in "ㅇㅏㄴㄴㅕㅇ":
        p.get_by_role("button", name=letter, exact=True).tap()
    assert p.input_value("#prompt") == "안녕"
    assert p.locator("#prompt").bounding_box()["y"] < p.locator(".touchkeys").bounding_box()["y"]
    p.tap("#go")
    assert "전송하지" in p.inner_text(".thread")
    assert not p.evaluate('events.some(e=>e[0]==="command")')
    p.tap(".connection")
    assert "Weston" in p.inner_text(".thread")
    p.tap(".homeKey")
    assert p.evaluate("events.at(-1)") == ["home"]
    print("touch, Korean, status and offline boundary OK")
    p.evaluate('receive("prefs",{...prefs,configured:true})')
    p.tap("#prompt")
    p.get_by_role("button",name="ABC",exact=True).tap()
    for letter in "hello":
        p.get_by_role("button",name=letter,exact=True).tap()
    p.tap("#go")
    assert p.evaluate('events.filter(e=>e[0]==="command")') == [["command","hello"]]
    p.evaluate('receive("answering","partial")')
    p.evaluate('receive("end",{kind:"reply",text:"Mock response"})')
    assert "Mock response" in p.inner_text("#sheet")
    p.tap("#prompt")
    assert "Mock response" in p.inner_text(".thread")
    assert p.is_visible(".touchkeys")
    p.keyboard.press("F10")
    assert p.evaluate('events.at(-1)') == ["home"]
    assert not errors, errors
    print("configured mock command, answer, follow-up and home OK")
    browser.close()

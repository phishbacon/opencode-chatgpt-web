import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { chromium } from "playwright-core";
import { detectChatGptAccountCapabilities } from "../src/chatgpt-session";
import { ChatGptBrowserWorker, setChatGptThinkMode } from "../src/adapters/chatgpt-web/browser-worker";

const browserPath = process.env.CHATGPT_DOM_TEST_BROWSER;
const probe = { selectorTimeoutMs: 150, stableAbsenceMs: 0 };

test.skipIf(!browserPath)("setup reads the October inline control on paid accounts and rejects stale Luna selection (#932)", async () => {
  const browser = await chromium.launch({ executablePath: browserPath, headless: true });
  try {
    for (const paidRange of [3, 5]) {
      const page = await browser.newPage();
      let html = readFileSync(new URL('./fixtures/chatgpt-model-picker-power-2026-09-29.html', import.meta.url), 'utf8')
        .replace('data-tone="neutral"', 'data-composer-navigation-target="reasoning" data-selected-reasoning-effort="medium" aria-label="选择 ChatGPT 模型"');
      if (paidRange === 3) html = html.replace('["Instant", "Medium", "High", "Extra High", "Pro"]', '["Instant", "Medium", "High"]')
        .replaceAll('aria-valuemax="4"', 'aria-valuemax="2"').replace('Math.min(4,', 'Math.min(2,');
      await page.setContent('<script>window.pickerHeader=()=>"6";window.pickerStatus=(effort,value)=>`6 ${effort}, ${value+1}.`;</script>' + html);
      const composer = page.locator('#prompt-textarea');
      const draft = await composer.innerHTML();
      // This is the setup/reinstall reader, not just normal turn selection.
      expect(await detectChatGptAccountCapabilities(page, probe)).toEqual({
        solAvailable: true, extraHighAvailable: paidRange === 5, proAvailable: paidRange === 5,
      });
      expect(await page.locator('#picker').isVisible()).toBeFalse();
      expect(await composer.innerHTML()).toBe(draft);
      const worker = Object.create(ChatGptBrowserWorker.prototype) as any;
      for (const reasoning of ['low', 'medium']) {
        await expect(worker.selectModelAndEffort(page, 'gpt-5.6-luna', reasoning,
          { localToolsEnabled: false, solAvailable: false, extraHighAvailable: false, proAvailable: false }))
          .rejects.toMatchObject({ code: 'chatgpt_capabilities_stale', retryable: false });
      }
      expect(await composer.innerHTML()).toBe(draft);
      await page.close();
    }
  } finally { await browser.close(); }
}, 20_000);

test.skipIf(!browserPath)("only a unique recognized Think control proves a Luna account, without clicking or submitting", async () => {
  const browser = await chromium.launch({ executablePath: browserPath, headless: true });
  try {
    const page = await browser.newPage();
    const think = readFileSync(new URL('./fixtures/chatgpt-composer-think-2026-10-28.html', import.meta.url), 'utf8');
    for (const controls of [think, '<button type="button" aria-pressed="true">Think</button>']) {
      await page.setContent(`<form><div id="prompt-textarea" contenteditable="true">Keep my draft</div>${controls}</form>`);
      const before = await page.locator('form').innerHTML();
      expect(await detectChatGptAccountCapabilities(page, probe)).toEqual({ solAvailable: false, extraHighAvailable: false, proAvailable: false });
      expect(await page.locator('form').innerHTML()).toBe(before);
    }
    for (const controls of [
      '', '<button aria-haspopup="menu" data-composer-navigation-target="reasoning">6 High</button>',
      '<button type="button" aria-pressed="false" hidden>Think</button>',
      '<button type="button">Think</button>',
      '<button type="button" aria-pressed="false">Think harder</button>',
      '<button type="button" aria-pressed="false">Think</button><button type="button" aria-pressed="true">Think</button>',
    ]) {
      await page.setContent(`<form><div id="prompt-textarea" contenteditable="true">Keep my draft</div>${controls}</form>
        <button type="button" aria-pressed="false">Think</button>`);
      await expect(detectChatGptAccountCapabilities(page, probe)).rejects.toThrow("Could not identify ChatGPT's model controls");
      expect(await page.locator('#prompt-textarea').innerText()).toBe('Keep my draft');
    }
    await page.setContent('<form><div id="prompt-textarea" contenteditable="true">Keep my draft</div></form>');
    await expect(setChatGptThinkMode(page.locator('#prompt-textarea'), false))
      .rejects.toMatchObject({ code: 'chatgpt_model_controls_unavailable', retryable: false });
    expect(await page.locator('#prompt-textarea').innerText()).toBe('Keep my draft');
  } finally { await browser.close(); }
}, 60_000);

test.skipIf(!browserPath)("setup reads the turn row's effort range, not a bundled Latest row's wider slider", async () => {
  const browser = await chromium.launch({ executablePath: browserPath, headless: true });
  try {
    const page = await browser.newPage();
    // The live picker (2026-12-28) opens on a bundled Latest row ("6.2 Sol + 6 Pro") whose
    // power slider spans five stops, while the explicit "6" row turn selection uses stops
    // at High. Reading the bundled range reported Extra High and Pro for an account whose
    // composer refuses both, and Bigger Context staging then planned around them.
    await page.setContent(`<form><div id="prompt-textarea" contenteditable="true">Draft</div>
      <button type="button" data-composer-navigation-target="reasoning" data-selected-reasoning-effort="medium" aria-haspopup="menu" aria-controls="picker" aria-expanded="false">Medium</button></form>
      <div id="picker" role="menu" data-model-picker-view="simple" hidden>
        <div id="slider-pane" data-active="true">
          <div role="menuitem" data-model-picker-view-toggle="true" tabindex="0"><div data-menu-row-content="true"><span>Choose model</span></div></div>
          <div role="menuitem" aria-describedby="status hint" data-reasoning-slider="true" tabindex="-1">
            <div data-menu-row-content="true"><span><div data-model-picker-power-slider style="height:30px;width:250px"></div></span></div>
          </div>
          <span aria-live="polite" id="status" role="status"></span>
          <span id="hint">Use Left and Right arrow keys to adjust power</span>
        </div>
        <div id="rows-pane" data-active="false" aria-hidden="true" inert>
          <div role="menuitemradio" aria-checked="true" data-family="6.2" tabindex="-1"><div data-menu-row-content="true"><span>Latest</span></div></div>
          <div role="menuitemradio" aria-checked="false" data-family="6" tabindex="-1"><div data-menu-row-content="true"><span>6</span></div></div>
        </div>
      </div>
      <script>
        const ranges = { "6.2": ["Instant", "Medium", "High", "Extra High", "Pro"], "6": ["Instant", "Medium", "High"] };
        let family = "6.2", value = 1;
        const control = document.querySelector("button"), menu = document.querySelector("#picker");
        const sliderPane = document.querySelector("#slider-pane"), rowsPane = document.querySelector("#rows-pane");
        function render() {
          const efforts = ranges[family];
          value = Math.min(value, efforts.length - 1);
          document.querySelector("[data-model-picker-power-slider]").innerHTML =
            '<span data-orientation="horizontal" aria-disabled="false">'
            + efforts.map((_, i) => '<span data-selected="' + (i <= value) + '"></span>').join("")
            + '<span role="slider" aria-hidden="true" aria-valuemin="0" aria-valuemax="' + (efforts.length - 1) + '" aria-valuenow="' + value + '"></span></span>';
          document.querySelector("#status").textContent = (family === "6.2" ? "6.2" : "6") + " " + efforts[value] + ", " + (value + 1) + ".";
        }
        function showSlider() {
          rowsPane.hidden = true; rowsPane.setAttribute("aria-hidden", "true"); rowsPane.inert = true;
          sliderPane.hidden = false; sliderPane.removeAttribute("aria-hidden");
          render();
        }
        function showRows() {
          sliderPane.hidden = true; sliderPane.setAttribute("aria-hidden", "true");
          rowsPane.hidden = false; rowsPane.removeAttribute("aria-hidden"); rowsPane.inert = false;
        }
        control.onclick = () => { menu.hidden = false; control.setAttribute("aria-expanded", "true"); showSlider(); };
        document.querySelector('[data-model-picker-view-toggle="true"]').onclick = () => showRows();
        for (const row of document.querySelectorAll('[role="menuitemradio"]')) {
          row.onclick = () => {
            family = row.dataset.family;
            for (const other of document.querySelectorAll('[role="menuitemradio"]')) {
              other.setAttribute("aria-checked", String(other === row));
            }
            showSlider();
          };
        }
        render();
        document.addEventListener("keydown", event => {
          if (event.key === "Escape") {
            menu.hidden = true; control.setAttribute("aria-expanded", "false");
            control.textContent = ranges[family][value];
          }
        });
      </script>`);
    expect(await detectChatGptAccountCapabilities(page, { ...probe, selectFamily: "6" })).toEqual({
      solAvailable: true, extraHighAvailable: false, proAvailable: false,
    });
    expect(await page.locator('#picker').isVisible()).toBeFalse();
    expect(await page.locator('[role="menuitemradio"][aria-checked="true"]').innerText()).toBe("6");
  } finally { await browser.close(); }
}, 30_000);

// Real-browser, local-only acceptance flow using the built production site.
// Start it first:  pnpm build && pnpm preview --port 4173
// Then:            pnpm test:e2e
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright-core";

const baseUrl = process.env.E2E_URL ?? "http://127.0.0.1:4173/";
const cwd = process.cwd();
const fixtures = path.resolve(cwd, "tests", "fixtures");
const artifacts = path.resolve(cwd, process.env.E2E_OUT ?? "artifacts/e2e");
const executablePath = process.env.CHROME_PATH ?? "C:/Program Files/Google/Chrome/Application/chrome.exe";
const fixture = (name) => path.join(fixtures, name);
const allDemos = [
  "demo-01-sky.png", "demo-02-coral.jpg", "demo-03-gold.webp", "demo-04-violet.png",
  "demo-05-mint.png", "demo-06-rose.png", "demo-07-indigo.png", "demo-08-sand.png",
  "demo-09-forest.png", "demo-10-plum.png", "demo-11-slate.png", "demo-12-amber.png",
];
const actualPromo = path.resolve(cwd, "..", "素材", "84b8345fdac79bb0892a3f7c189fd11f.jpg");
const hasActualPromo = existsSync(actualPromo);
await mkdir(artifacts, { recursive: true });
const browser = await chromium.launch({ executablePath, headless: true });
const publicGatePassword = process.env.E2E_SITE_PASSWORD;
const report = { baseUrl, browser: await browser.version(), hasActualPromo, passwordGate: Boolean(publicGatePassword), scenarios: {} };

async function newPage(viewport) {
  const context = await browser.newContext({ viewport, locale: "zh-CN", acceptDownloads: true, deviceScaleFactor: 1 });
  const page = await context.newPage();
  const consoleErrors = [];
  const pageErrors = [];
  const requests = [];
  page.on("console", (message) => {
    if (message.type() !== "error") return;
    // A temporary Netlify password gate answers the initial page request with
    // HTTP 401 before the visitor enters the shared password. That gate log is
    // expected only when a gate password was explicitly supplied for this run.
    if (publicGatePassword && message.text().includes("status of 401")) return;
    consoleErrors.push(message.text());
  });
  page.on("pageerror", (error) => pageErrors.push(String(error)));
  page.on("request", (request) => requests.push({ method: request.method(), url: request.url(), type: request.resourceType() }));
  return { context, page, consoleErrors, pageErrors, requests };
}

async function open(page) {
  await page.goto(baseUrl, { waitUntil: "domcontentloaded", timeout: 90_000 });
  // Optional password gate for temporary no-account preview hosts. The
  // password is supplied only through the environment, never in the repo.
  const gate = page.locator('input[name="password"]');
  if (await gate.isVisible().catch(() => false)) {
    const password = process.env.E2E_SITE_PASSWORD;
    if (!password) throw new Error("This preview host asks for a password; set E2E_SITE_PASSWORD.");
    await Promise.all([
      page.waitForNavigation({ waitUntil: "domcontentloaded", timeout: 90_000 }),
      gate.fill(password).then(() => gate.press("Enter")),
    ]);
  }
  await page.waitForLoadState("networkidle", { timeout: 90_000 });
  await page.waitForTimeout(1050);
}

async function saveDownload(page, buttonName, fileName) {
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.locator(buttonName === "下载 Word" ? "button.primary-download" : "button.outline-download").click(),
  ]);
  const destination = path.join(artifacts, fileName);
  await download.saveAs(destination);
  return { suggestedFilename: download.suggestedFilename(), destination };
}

async function expectNoPageErrors(name, errors) {
  assert.deepEqual(errors.pageErrors, [], `${name}: page errors`);
  assert.deepEqual(errors.consoleErrors, [], `${name}: console errors`);
}

try {
  // ── Scenario 1: phone viewport, mixed inputs, real promo, failure, downloads, privacy, refresh ──
  {
    const vp = { width: 390, height: 844 };
    const { context, page, consoleErrors, pageErrors, requests } = await newPage(vp);
    await open(page);
    assert.equal(await page.title(), "卡图打印助手 · 把卡图排成 A4 打印稿");
    assert.equal(await page.locator("h1").innerText(), "卡图打印稿");
    assert.equal(await page.locator('meta[name="author"]').getAttribute("content"), "at");
    assert.equal(await page.locator(".brand-maker").innerText(), "by at");
    assert.match(await page.locator(".site-footer").innerText(), /网站制作者：at/);
    assert.equal(await page.locator(".brand-mark img").evaluate((image) => image.complete && image.naturalWidth === 360), true);
    assert.equal(await page.locator(".generate-button").isDisabled(), true);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0);
    assert.equal(await page.evaluate(async () => (await indexedDB.databases()).length), 0);

    const baseline = requests.filter((r) => r.url.startsWith("http")).length;
    await page.getByRole("button", { name: "使用提示", exact: true }).first().click();
    await page.getByRole("dialog").waitFor();
    assert.match(await page.getByRole("dialog").innerText(), /不上传到服务器/);
    assert.match(await page.getByRole("dialog").innerText(), /仅用于个人合法打印/);
    await page.screenshot({ path: path.join(artifacts, "mobile-terms.png"), fullPage: false });
    await page.getByRole("button", { name: "我知道了", exact: true }).click();
    assert.equal(await page.getByRole("dialog").count(), 0);

    const mixedFiles = [fixture("demo-01-sky.png"), fixture("demo-02-coral.jpg"), fixture("demo-03-gold.webp"), fixture("promo-demo.jpg"), fixture("unrelated.jpg")];
    if (hasActualPromo) mixedFiles.push(actualPromo);
    await page.locator("#card-files").setInputFiles(mixedFiles);
    await page.locator(".file-row").nth(mixedFiles.length - 1).waitFor();
    assert.equal(await page.locator(".file-row").count(), mixedFiles.length);
    assert.equal(await page.locator(".status-pill", { hasText: "待生成" }).count(), mixedFiles.length);

    // A browser file picker can bypass `accept`; the app must reject by content.
    await page.locator("#card-files").setInputFiles([
      { name: "fake-card.jpg", mimeType: "image/jpeg", buffer: Buffer.from("GIF89a-not-really-a-jpeg") },
    ]);
    await page.locator(".notice-warning").waitFor();
    assert.match(await page.locator(".notice-warning").innerText(), /1 个文件没有加入本次排版/);
    assert.match(await page.locator(".notice-warning").innerText(), /暂不支持这种格式/);
    assert.equal(await page.locator(".file-row").count(), mixedFiles.length);
    await page.locator(".notice-close").click();
    assert.equal(await page.locator(".notice-warning").count(), 0);
    await page.screenshot({ path: path.join(artifacts, "mobile-selected.png"), fullPage: true });

    await page.locator(".check-label").click();
    assert.equal(await page.locator(".generate-button").isEnabled(), true);
    assert.equal(await page.locator(".under-button").innerText().then((s) => s.includes(`将排成 ${Math.ceil(mixedFiles.length * 4 / 9)} 页`)), true);
    await page.locator(".generate-button").click();
    await page.locator(".outputs").waitFor({ state: "visible", timeout: 90_000 });
    await page.waitForTimeout(450);

    const expectedValid = 4 + (hasActualPromo ? 1 : 0); // three finished demos + synthetic promo (+ real promo)
    const expectedPlacements = expectedValid * 4;
    const expectedPages = Math.ceil(expectedPlacements / 9);
    assert.deepEqual(await page.locator(".metrics strong").allInnerTexts(), [String(expectedValid), String(expectedPlacements), String(expectedPages)]);
    const rows = await page.locator(".file-row").allInnerTexts();
    assert.match(rows[0], /整卡可用/);
    assert.match(rows[1], /整卡可用/);
    assert.match(rows[2], /整卡可用/);
    assert.match(rows[3], /已裁出卡面/);
    assert.match(rows[3], /471×656 px/);
    assert.match(rows[4], /未采用/);
    assert.match(rows[4], /未识别到完整卡片，请先裁好再上传/);
    if (hasActualPromo) {
      assert.match(rows[5], /已裁出卡面/);
      assert.match(rows[5], /387×540 px/);
    }
    assert.match(await page.locator(".outputs").innerText(), new RegExp(`${expectedValid} 款 · 共 ${expectedPlacements} 张 · ${expectedPages} 页`));
    assert.match(await page.locator(".skipped-note").innerText(), /有 1 张未采用/);
    assert.equal(await page.locator(".sheet-cell.is-filled").count(), 9);
    for (let p = 2; p <= expectedPages; p += 1) {
      await page.getByRole("button", { name: "下一页预览", exact: true }).click();
      assert.match(await page.locator(".sheet-meta").innerText(), new RegExp(`${p} / ${expectedPages}`));
      const filled = Math.min(9, expectedPlacements - (p - 1) * 9);
      assert.equal(await page.locator(".sheet-cell.is-filled").count(), filled);
    }
    await page.getByRole("button", { name: "上一页预览", exact: true }).click();
    await page.waitForTimeout(500);
    await page.screenshot({ path: path.join(artifacts, "mobile-results.png"), fullPage: true });
    await page.screenshot({ path: path.join(artifacts, "mobile-results-viewport.png"), fullPage: false });

    const docx = await saveDownload(page, "下载 Word", "mixed-batch.docx");
    const pdf = await saveDownload(page, "下载 PDF", "mixed-batch.pdf");
    assert.match(docx.suggestedFilename, new RegExp(`^卡图打印_A4_${expectedValid}款_${expectedPlacements}张_${expectedPages}页\\.docx$`));
    assert.match(pdf.suggestedFilename, new RegExp(`^卡图打印_A4_${expectedValid}款_${expectedPlacements}张_${expectedPages}页\\.pdf$`));

    const httpRequestsAfterLoad = requests.filter((r) => r.url.startsWith("http")).slice(baseline);
    assert.deepEqual(httpRequestsAfterLoad, [], "no network traffic after page load (uploads/exports must stay local)");
    const storageState = await page.evaluate(async () => ({
      local: Object.keys(localStorage), session: Object.keys(sessionStorage),
      cookies: document.cookie, dbs: (await indexedDB.databases()).map((d) => d.name),
    }));
    assert.deepEqual(storageState, { local: [], session: [], cookies: "", dbs: [] });
    await expectNoPageErrors("mixed mobile", { consoleErrors, pageErrors });

    await page.reload({ waitUntil: "networkidle" });
    await page.waitForTimeout(1050);
    assert.equal(await page.locator(".file-row").count(), 0);
    assert.equal(await page.locator(".outputs").count(), 0);
    assert.deepEqual(await page.locator(".metrics strong").allInnerTexts(), ["0", "0", "—"]);
    report.scenarios.mixedMobile = {
      viewport: vp, acceptedFiles: mixedFiles.length, validDesigns: expectedValid, placements: expectedPlacements,
      pages: expectedPages, croppedRealTo: hasActualPromo ? "387×540" : "not included", rejected: 1,
      downloads: [docx.suggestedFilename, pdf.suggestedFilename], networkRequestsAfterLoad: 0, storageAfterRefresh: storageState, consoleErrors, pageErrors,
    };
    console.log("PASS scenario 1 mixed mobile", report.scenarios.mixedMobile);
    await context.close();
  }

  // ── Scenario 2: desktop, the full 12-design print run, copies setting, reset ──
  {
    const vp = { width: 1440, height: 1000 };
    const { context, page, consoleErrors, pageErrors, requests } = await newPage(vp);
    await open(page);
    await page.screenshot({ path: path.join(artifacts, "desktop-empty.png"), fullPage: true });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0);
    const baseline = requests.length;
    await page.locator("#card-files").setInputFiles(allDemos.map(fixture));
    await page.locator(".file-row").nth(11).waitFor();
    assert.deepEqual(await page.locator(".metrics strong").allInnerTexts(), ["12", "48", "6"]);
    await page.screenshot({ path: path.join(artifacts, "desktop-selected.png"), fullPage: true });
    await page.locator(".check-label").click();
    await page.locator(".generate-button").click();
    await page.locator(".outputs").waitFor({ state: "visible", timeout: 90_000 });
    await page.waitForTimeout(500);
    assert.deepEqual(await page.locator(".metrics strong").allInnerTexts(), ["12", "48", "6"]);
    assert.match(await page.locator(".success-line").innerText(), /12 款 · 共 48 张 · 6 页/);
    assert.equal(await page.locator(".status-pill", { hasText: "整卡可用" }).count(), 12);
    for (let p = 2; p <= 6; p += 1) {
      await page.getByRole("button", { name: "下一页预览", exact: true }).click();
      assert.match(await page.locator(".sheet-meta").innerText(), new RegExp(`${p} / 6`));
    }
    assert.equal(await page.locator(".sheet-cell.is-filled").count(), 3);
    await page.getByRole("button", { name: "上一页预览", exact: true }).click();
    await page.waitForTimeout(500);
    await page.screenshot({ path: path.join(artifacts, "desktop-results.png"), fullPage: true });
    const docx = await saveDownload(page, "下载 Word", "twelve-designs-4copies.docx");
    const pdf = await saveDownload(page, "下载 PDF", "twelve-designs-4copies.pdf");
    assert.match(docx.suggestedFilename, /^卡图打印_A4_12款_48张_6页\.docx$/);
    assert.match(pdf.suggestedFilename, /^卡图打印_A4_12款_48张_6页\.pdf$/);
    assert.deepEqual(requests.slice(baseline).filter((r) => r.url.startsWith("http")), []);

    // Changing the setting must invalidate old download links and update preview/page math.
    await page.getByRole("button", { name: "增加统一份数", exact: true }).click();
    assert.equal(await page.locator(".outputs").count(), 0);
    assert.deepEqual(await page.locator(".metrics strong").allInnerTexts(), ["12", "60", "7"]);
    assert.equal(await page.locator(".generate-button").isEnabled(), true);
    // Already-recognised cards do not need re-cropping; export uses the new setting.
    await page.locator(".generate-button").click();
    await page.locator(".outputs").waitFor({ state: "visible", timeout: 90_000 });
    assert.match(await page.locator(".success-line").innerText(), /12 款 · 共 60 张 · 7 页/);
    await page.getByRole("button", { name: "全部清空", exact: true }).click();
    assert.equal(await page.locator(".file-row").count(), 0);
    assert.equal(await page.locator(".outputs").count(), 0);
    assert.deepEqual(await page.locator(".metrics strong").allInnerTexts(), ["0", "0", "—"]);
    await expectNoPageErrors("12 designs desktop", { consoleErrors, pageErrors });
    report.scenarios.fullReferenceRun = {
      viewport: vp, validDesigns: 12, firstRun: { copies: 4, placements: 48, pages: 6 },
      secondRunAfterSettingChange: { copies: 5, placements: 60, pages: 7 },
      downloads: [docx.suggestedFilename, pdf.suggestedFilename], networkRequestsAfterLoad: 0, consoleErrors, pageErrors,
    };
    console.log("PASS scenario 2 twelve designs × four", report.scenarios.fullReferenceRun);
    await context.close();
  }

  // ── Scenario 3: copies upper/lower bounds and copies=9 export ──
  {
    const vp = { width: 390, height: 844 };
    const { context, page, consoleErrors, pageErrors } = await newPage(vp);
    await open(page);
    await page.locator("#card-files").setInputFiles(allDemos.slice(0, 3).map(fixture));
    await page.locator(".file-row").nth(2).waitFor();
    for (let i = 0; i < 6; i += 1) {
      const down = page.getByRole("button", { name: "减少统一份数", exact: true });
      if (await down.isEnabled()) await down.click();
    }
    assert.equal(await page.locator(".stepper-value strong").innerText(), "1");
    assert.equal(await page.getByRole("button", { name: "减少统一份数", exact: true }).isDisabled(), true);
    assert.deepEqual(await page.locator(".metrics strong").allInnerTexts(), ["3", "3", "1"]);
    for (let i = 0; i < 8; i += 1) {
      const up = page.getByRole("button", { name: "增加统一份数", exact: true });
      if (await up.isEnabled()) await up.click();
    }
    assert.equal(await page.locator(".stepper-value strong").innerText(), "9");
    assert.equal(await page.getByRole("button", { name: "增加统一份数", exact: true }).isDisabled(), true);
    assert.deepEqual(await page.locator(".metrics strong").allInnerTexts(), ["3", "27", "3"]);
    await page.locator(".check-label").click();
    await page.locator(".generate-button").click();
    await page.locator(".outputs").waitFor({ state: "visible", timeout: 90_000 });
    assert.match(await page.locator(".success-line").innerText(), /3 款 · 共 27 张 · 3 页/);
    await page.screenshot({ path: path.join(artifacts, "mobile-nine-copies.png"), fullPage: true });
    const docx = await saveDownload(page, "下载 Word", "three-designs-9copies.docx");
    const pdf = await saveDownload(page, "下载 PDF", "three-designs-9copies.pdf");
    assert.match(docx.suggestedFilename, /^卡图打印_A4_3款_27张_3页\.docx$/);
    assert.match(pdf.suggestedFilename, /^卡图打印_A4_3款_27张_3页\.pdf$/);
    await expectNoPageErrors("copies bounds", { consoleErrors, pageErrors });
    report.scenarios.copiesBounds = {
      viewport: vp, lowerBound: 1, upperBound: 9, exported: { designs: 3, copies: 9, placements: 27, pages: 3 },
      downloads: [docx.suggestedFilename, pdf.suggestedFilename], consoleErrors, pageErrors,
    };
    console.log("PASS scenario 3 copies 1–9", report.scenarios.copiesBounds);
    await context.close();
  }

  // ── Scenario 4: one complete card at an arbitrary place in a portrait screenshot ──
  {
    const vp = { width: 390, height: 844 };
    const { context, page, consoleErrors, pageErrors, requests } = await newPage(vp);
    await open(page);
    const baseline = requests.filter((r) => r.url.startsWith("http")).length;
    await page.locator("#card-files").setInputFiles([fixture("portrait-demo.png")]);
    await page.locator(".file-row").waitFor();
    assert.match(await page.locator(".file-row").innerText(), /待生成/);
    await page.locator(".check-label").click();
    await page.locator(".generate-button").click();
    await page.locator(".outputs").waitFor({ state: "visible", timeout: 90_000 });
    await page.waitForTimeout(500);
    const row = await page.locator(".file-row").innerText();
    assert.match(row, /已裁出卡面/);
    assert.match(row, /286×404 px/);
    assert.match(await page.locator(".success-line").innerText(), /1 款 · 共 4 张 · 1 页/);
    assert.equal(await page.locator(".sheet-cell.is-filled").count(), 4);
    assert.deepEqual(
      requests.filter((r) => r.url.startsWith("http")).slice(baseline),
      [],
      "portrait screenshot detection and export must stay local",
    );
    await page.screenshot({ path: path.join(artifacts, "mobile-portrait-screenshot.png"), fullPage: true });
    const docx = await saveDownload(page, "下载 Word", "portrait-screenshot.docx");
    const pdf = await saveDownload(page, "下载 PDF", "portrait-screenshot.pdf");
    assert.match(docx.suggestedFilename, /^卡图打印_A4_1款_4张_1页\.docx$/);
    assert.match(pdf.suggestedFilename, /^卡图打印_A4_1款_4张_1页\.pdf$/);
    await expectNoPageErrors("portrait screenshot", { consoleErrors, pageErrors });
    report.scenarios.portraitScreenshot = {
      viewport: vp, inputSize: "480×820", foundBox: "70,188,286×404", croppedTo: "286×404",
      exported: { designs: 1, copies: 4, placements: 4, pages: 1 },
      downloads: [docx.suggestedFilename, pdf.suggestedFilename], networkRequestsAfterLoad: 0, consoleErrors, pageErrors,
    };
    console.log("PASS scenario 4 portrait screenshot", report.scenarios.portraitScreenshot);
    await context.close();
  }

  // ── Scenario 5: tutorial video cover and creator account links ──
  {
    const expectedLinks = [
      "https://www.bilibili.com/video/BV1AeSEziE6E?vd_source=c8d718442e2dd0729075ec83c07e3a06",
      "https://www.bilibili.com/video/BV1AeSEziE6E?vd_source=c8d718442e2dd0729075ec83c07e3a06",
      "https://space.bilibili.com/344247501",
      "https://github.com/1727538613",
    ];
    const vp = { width: 390, height: 844 };
    const { context, page, consoleErrors, pageErrors, requests } = await newPage(vp);
    await open(page);
    const baseline = requests.filter((r) => r.url.startsWith("http")).length;
    const resource = page.locator(".video-resource");
    await resource.scrollIntoViewIfNeeded();
    await page.waitForTimeout(250);
    const layout = await resource.evaluate((element) => {
      const image = element.querySelector("img");
      const box = element.getBoundingClientRect();
      return {
        pageOverflow: document.documentElement.scrollWidth - innerWidth,
        box: { width: Math.round(box.width), height: Math.round(box.height) },
        image: { complete: image.complete, width: image.naturalWidth, height: image.naturalHeight },
        links: [...element.querySelectorAll("a")].map((link) => ({
          text: link.getAttribute("aria-label") ?? link.innerText.replaceAll("\n", " ").trim(),
          href: link.href,
          target: link.target,
          rel: link.rel,
        })),
      };
    });
    assert.equal(layout.pageOverflow, 0);
    assert.equal(layout.box.width, 358);
    assert.deepEqual(layout.image, { complete: true, width: 1920, height: 1080 });
    assert.equal(layout.links.length, expectedLinks.length);
    assert.deepEqual(layout.links.map((link) => link.href), expectedLinks);
    for (const link of layout.links) {
      assert.equal(link.target, "_blank");
      assert.match(link.rel, /noopener/);
      assert.match(link.rel, /noreferrer/);
    }
    assert.match(layout.links[0].text, /在哔哩哔哩观看/);
    assert.match(layout.links[1].text, /手机一键完成tcg打印排版/);
    assert.match(layout.links[2].text, /B站账号.*不__之身/);
    assert.match(layout.links[3].text, /GitHub账号.*1727538613/);
    await page.screenshot({ path: path.join(artifacts, "mobile-video-footer.png"), fullPage: true });
    await resource.screenshot({ path: path.join(artifacts, "mobile-video-resource.png") });
    assert.deepEqual(requests.filter((r) => r.url.startsWith("http")).slice(baseline), [], "the cover must load before interaction and add no request later");

    // A real click on each link opens a new tab at the intended account/video.
    // Mock only the external destination response so this local test stays
    // deterministic and never depends on Bilibili/GitHub being reachable.
    await context.route(/^https:\/\//, (route) => route.fulfill({ status: 200, contentType: "text/html", body: "<!doctype html><title>external destination</title>ok" }));
    for (let index = 0; index < expectedLinks.length; index += 1) {
      const [popup] = await Promise.all([
        context.waitForEvent("page"),
        page.locator(".video-resource a").nth(index).click(),
      ]);
      await popup.waitForURL(expectedLinks[index], { waitUntil: "domcontentloaded" });
      assert.equal(popup.url(), expectedLinks[index]);
      await popup.close();
    }
    await expectNoPageErrors("video and creator links", { consoleErrors, pageErrors });

    await page.setViewportSize({ width: 1440, height: 1000 });
    await resource.scrollIntoViewIfNeeded();
    await page.waitForTimeout(150);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0);
    await resource.screenshot({ path: path.join(artifacts, "desktop-video-resource.png") });
    assert.equal(await page.locator(".video-title a").first().evaluate((link) => getComputedStyle(link).fontSize), "26px");
    report.scenarios.videoLinks = {
      viewport: vp,
      links: layout.links.map(({ text, href }) => ({ text, href })),
      cover: { source: "./brand/video-cover.jpg", naturalSize: "1920×1080" },
      newTabClickTargets: expectedLinks,
      screenshots: ["mobile-video-footer.png", "mobile-video-resource.png", "desktop-video-resource.png"],
      consoleErrors,
      pageErrors,
    };
    console.log("PASS scenario 5 video cover and creator links", report.scenarios.videoLinks);
    await context.close();
  }

  // ── Scenario 6: older phone WebViews without Blob.arrayBuffer ──
  {
    const vp = { width: 390, height: 844 };
    const { context, page, consoleErrors, pageErrors, requests } = await newPage(vp);
    await page.addInitScript(() => {
      Object.defineProperty(Blob.prototype, "arrayBuffer", { value: undefined, configurable: true });
    });
    await open(page);
    assert.equal(await page.evaluate(() => typeof Blob.prototype.arrayBuffer), "undefined");
    const baseline = requests.filter((r) => r.url.startsWith("http")).length;
    // One cropped screenshot and one already-finished card cover both byte-read
    // paths: image-to-PNG canvas output and raw ready-card bytes.
    await page.locator("#card-files").setInputFiles([fixture("portrait-demo.png"), fixture("demo-01-sky.png")]);
    await page.locator(".file-row").nth(1).waitFor();
    assert.equal(await page.locator(".file-row").count(), 2);
    assert.equal(await page.locator(".notice-warning").count(), 0);
    assert.match(await page.locator(".file-row").nth(0).innerText(), /待生成/);
    assert.match(await page.locator(".file-row").nth(1).innerText(), /待生成/);
    await page.locator(".check-label").click();
    await page.locator(".generate-button").click();
    await page.locator(".outputs").waitFor({ state: "visible", timeout: 90_000 });
    await page.waitForTimeout(300);
    assert.match(await page.locator(".success-line").innerText(), /2 款 · 共 8 张 · 1 页/);
    assert.equal(await page.locator(".file-row.status-cropped").count(), 1);
    assert.equal(await page.locator(".file-row.status-ready").count(), 1);
    assert.equal(await page.locator(".notice-warning").count(), 0);
    assert.equal(await page.locator(".sheet-cell.is-filled").count(), 8);
    assert.deepEqual(requests.filter((r) => r.url.startsWith("http")).slice(baseline), [], "legacy API fallback must stay local");
    await page.screenshot({ path: path.join(artifacts, "mobile-legacy-webview-read-fallback.png"), fullPage: true });
    await expectNoPageErrors("legacy WebView blob fallback", { consoleErrors, pageErrors });
    report.scenarios.legacyBlobFallback = {
      viewport: vp,
      blobArrayBuffer: "undefined",
      rows: 2,
      statuses: ["cropped", "ready"],
      generated: { designs: 2, copies: 4, placements: 8, pages: 1 },
      screenshots: ["mobile-legacy-webview-read-fallback.png"],
      networkRequestsAfterLoad: 0,
      consoleErrors,
      pageErrors,
    };
    console.log("PASS scenario 6 legacy WebView blob fallback", report.scenarios.legacyBlobFallback);
    await context.close();
  }

  // ── Scenario 7: adjustable card size, custom dimensions and gap ──
  {
    const vp = { width: 390, height: 844 };
    const { context, page, consoleErrors, pageErrors, requests } = await newPage(vp);
    await open(page);
    const baseline = requests.filter((r) => r.url.startsWith("http")).length;
    const meta = page.locator(".sheet-meta");
    const gapInput = page.locator('input[aria-label="卡与卡的间距（毫米）"]');
    assert.deepEqual(await page.locator("#card-size-preset option").allInnerTexts(), [
      "标准 63 × 88 mm",
      "小号（游戏王）59×86mm",
      "自定义长宽",
    ]);
    assert.match(await meta.innerText(), /3 × 3 张\/页 · 卡位 63 × 88 mm · 间距 4 mm/);
    await page.locator("#card-files").setInputFiles([
      fixture("demo-01-sky.png"), fixture("demo-02-coral.jpg"), fixture("demo-03-gold.webp"), fixture("demo-04-violet.png"),
    ]);
    await page.locator(".file-row").nth(3).waitFor();

    // Gap-only change: the default 63×88 boxes with a 10mm gap become 2×2.
    await gapInput.fill("10");
    assert.match(await meta.innerText(), /2 × 2 张\/页 · 卡位 63 × 88 mm · 间距 10 mm/);
    assert.equal(await page.locator(".sheet-cell").count(), 4);
    assert.deepEqual(await page.locator(".metrics strong").allInnerTexts(), ["4", "16", "4"]);
    await page.locator(".layout-settings").screenshot({ path: path.join(artifacts, "layout-gap-10-mobile.png") });

    // Custom 46×66mm with 3mm gaps becomes 4×3 = 12 per page.
    await page.locator("#card-size-preset").selectOption("custom");
    await page.locator('input[aria-label="自定义卡牌宽度（毫米）"]').fill("46");
    await page.locator('input[aria-label="自定义卡牌高度（毫米）"]').fill("66");
    await gapInput.fill("3");
    assert.match(await meta.innerText(), /4 × 3 张\/页 · 卡位 46 × 66 mm · 间距 3 mm/);
    assert.equal(await page.locator(".sheet-cell").count(), 12);
    assert.deepEqual(await page.locator(".metrics strong").allInnerTexts(), ["4", "16", "2"]);
    assert.match(await page.locator(".under-button").innerText(), /勾选上方确认/);

    // Invalid values stay visible while focused, block generation, and restore
    // the last valid setting on blur.
    await page.locator(".check-label").click();
    await page.locator('input[aria-label="自定义卡牌宽度（毫米）"]').fill("20");
    await page.locator(".layout-error").waitFor();
    assert.match(await page.locator(".layout-error").innerText(), /宽 30–197 mm/);
    assert.equal(await page.locator(".generate-button").isDisabled(), true);
    await page.locator("#layout-title").click();
    await page.waitForTimeout(80);
    assert.equal(await page.locator('input[aria-label="自定义卡牌宽度（毫米）"]').inputValue(), "46");
    assert.equal(await page.locator(".layout-error").count(), 0);
    assert.equal(await page.locator(".generate-button").isEnabled(), true);
    assert.match(await page.locator(".under-button").innerText(), /将排成 2 页/);
    await page.locator(".layout-settings").screenshot({ path: path.join(artifacts, "layout-custom-mobile.png") });

    await page.locator(".generate-button").click();
    await page.locator(".outputs").waitFor({ state: "visible", timeout: 90_000 });
    await page.waitForTimeout(300);
    assert.match(await page.locator(".success-line").innerText(), /4 款 · 共 16 张 · 2 页/);
    assert.equal(await page.locator(".sheet-cell.is-filled").count(), 12);
    assert.match(await page.locator(".sheet-meta").innerText(), /1 \/ 2/);
    await page.screenshot({ path: path.join(artifacts, "mobile-layout-custom-generated.png"), fullPage: true });
    await page.locator(".inspector").screenshot({ path: path.join(artifacts, "layout-custom-preview.png") });
    const docx = await saveDownload(page, "下载 Word", "custom-layout.docx");
    const pdf = await saveDownload(page, "下载 PDF", "custom-layout.pdf");
    assert.match(docx.suggestedFilename, /^卡图打印_A4_4款_16张_2页\.docx$/);
    assert.match(pdf.suggestedFilename, /^卡图打印_A4_4款_16张_2页\.pdf$/);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0);

    // A layout change invalidates old documents even when page count happens
    // to remain the same. Selecting a preset also restores preset dimensions.
    await page.locator("#card-size-preset").selectOption("standard");
    await page.locator(".outputs").waitFor({ state: "detached" });
    assert.match(await meta.innerText(), /3 × 3 张\/页 · 卡位 63 × 88 mm · 间距 3 mm/);
    assert.equal(await page.locator(".sheet-cell.is-filled").count(), 9);

    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.locator("#card-size-preset").selectOption("custom");
    await page.locator('input[aria-label="自定义卡牌宽度（毫米）"]').fill("46");
    await page.locator('input[aria-label="自定义卡牌高度（毫米）"]').fill("66");
    await gapInput.fill("3");
    await page.locator(".layout-settings").scrollIntoViewIfNeeded();
    await page.waitForTimeout(150);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0);
    await page.locator(".layout-settings").screenshot({ path: path.join(artifacts, "layout-custom-desktop.png") });
    assert.deepEqual(requests.filter((r) => r.url.startsWith("http")).slice(baseline), [], "layout controls must stay local");
    await expectNoPageErrors("custom card size and gap", { consoleErrors, pageErrors });
    report.scenarios.layoutSettings = {
      viewport: vp,
      presets: await page.locator("#card-size-preset option").allInnerTexts(),
      gapOnly: { gapMm: 10, columns: 2, rows: 2, pages: 4 },
      custom: { widthMm: 46, heightMm: 66, gapMm: 3, columns: 4, rows: 3, pages: 2, placements: 16 },
      invalidValue: { widthMm: 20, generationBlocked: true, restoredOnBlur: 46 },
      downloads: [docx.suggestedFilename, pdf.suggestedFilename],
      screenshots: ["layout-gap-10-mobile.png", "layout-custom-mobile.png", "layout-custom-preview.png", "layout-custom-desktop.png", "mobile-layout-custom-generated.png"],
      networkRequestsAfterLoad: 0,
      consoleErrors,
      pageErrors,
    };
    console.log("PASS scenario 7 adjustable card size and gap", report.scenarios.layoutSettings);
    await context.close();
  }

  // ── Scenario 8: each design has its own print count ──
  {
    const vp = { width: 390, height: 844 };
    const { context, page, consoleErrors, pageErrors, requests } = await newPage(vp);
    await open(page);
    const baseline = requests.filter((r) => r.url.startsWith("http")).length;
    const files = allDemos.slice(0, 4);
    await page.locator("#card-files").setInputFiles(files.map(fixture));
    await page.locator(".file-row").nth(3).waitFor();
    const rowTotals = async () => (await page.locator(".mini-stepper-value").allInnerTexts()).map((text) => text.replace(/\s+/g, ""));
    assert.deepEqual(await rowTotals(), ["4份", "4份", "4份", "4份"]);
    assert.match(await page.locator("#copies-title").innerText(), /统一设置份数/);
    assert.equal(await page.locator(".stepper-value strong").innerText(), "4");
    assert.equal(await page.getByRole("button", { name: "应用到全部", exact: true }).isEnabled(), true);

    const plus = (name) => page.getByRole("button", { name: `增加 ${name} 的份数`, exact: true });
    const minus = (name) => page.getByRole("button", { name: `减少 ${name} 的份数`, exact: true });
    for (let i = 0; i < 5; i += 1) await plus("demo-02-coral.jpg").click();
    for (let i = 0; i < 2; i += 1) await plus("demo-03-gold.webp").click();
    for (let i = 0; i < 3; i += 1) await minus("demo-04-violet.png").click();
    assert.deepEqual(await rowTotals(), ["4份", "9份", "6份", "1份"]);
    assert.equal(await plus("demo-02-coral.jpg").isDisabled(), true);
    assert.equal(await minus("demo-04-violet.png").isDisabled(), true);
    assert.deepEqual(await page.locator(".metrics strong").allInnerTexts(), ["4", "20", "3"]);
    await page.locator(".tray").screenshot({ path: path.join(artifacts, "per-card-copies-mobile.png") });
    await page.locator(".settings").screenshot({ path: path.join(artifacts, "bulk-copies-mobile.png") });
    await page.locator(".check-label").click();
    assert.match(await page.locator(".under-button").innerText(), /当前 4 款，共 20 张，将排成 3 页/);
    await page.locator(".generate-button").click();
    await page.locator(".outputs").waitFor({ state: "visible", timeout: 90_000 });
    await page.waitForTimeout(300);
    assert.match(await page.locator(".success-line").innerText(), /4 款 · 共 20 张 · 3 页/);
    assert.deepEqual(await page.locator(".metrics strong").allInnerTexts(), ["4", "20", "3"]);
    assert.equal(await page.locator(".sheet-cell.is-filled").count(), 9);
    for (const expectedFilled of [9, 2]) {
      await page.getByRole("button", { name: "下一页预览", exact: true }).click();
      assert.equal(await page.locator(".sheet-cell.is-filled").count(), expectedFilled);
    }
    assert.match(await page.locator(".sheet-meta").innerText(), /3 \/ 3/);
    await page.getByRole("button", { name: "上一页预览", exact: true }).click();
    await page.getByRole("button", { name: "上一页预览", exact: true }).click();
    await page.screenshot({ path: path.join(artifacts, "mobile-per-card-generated.png"), fullPage: true });
    const docx = await saveDownload(page, "下载 Word", "per-card-copies.docx");
    const pdf = await saveDownload(page, "下载 PDF", "per-card-copies.pdf");
    assert.match(docx.suggestedFilename, /^卡图打印_A4_4款_20张_3页\.docx$/);
    assert.match(pdf.suggestedFilename, /^卡图打印_A4_4款_20张_3页\.pdf$/);

    // A per-row change invalidates the old documents and recalculates the total.
    for (let i = 0; i < 7; i += 1) await minus("demo-02-coral.jpg").click();
    await page.locator(".outputs").waitFor({ state: "detached" });
    assert.deepEqual(await rowTotals(), ["4份", "2份", "6份", "1份"]);
    assert.deepEqual(await page.locator(".metrics strong").allInnerTexts(), ["4", "13", "2"]);
    assert.equal(await page.locator(".stepper-value strong").innerText(), "4", "individual edits must not rewrite the bulk target");
    // The explicit apply button can re-apply the same bulk target after divergence.
    await page.getByRole("button", { name: "应用到全部", exact: true }).click();
    assert.deepEqual(await rowTotals(), ["4份", "4份", "4份", "4份"]);
    assert.deepEqual(await page.locator(".metrics strong").allInnerTexts(), ["4", "16", "2"]);
    assert.equal(await page.locator(".outputs").count(), 0);
    assert.deepEqual(requests.filter((r) => r.url.startsWith("http")).slice(baseline), [], "per-card counts must stay local");
    await expectNoPageErrors("per-card copies", { consoleErrors, pageErrors });
    report.scenarios.perCardCopies = {
      viewport: vp,
      individualCounts: [4, 9, 6, 1],
      total: 20,
      pages: [9, 9, 2],
      lowerBound: 1,
      upperBound: 9,
      bulkTargetAfterIndividualEdits: 4,
      afterApplyToAll: [4, 4, 4, 4],
      downloads: [docx.suggestedFilename, pdf.suggestedFilename],
      screenshots: ["per-card-copies-mobile.png", "bulk-copies-mobile.png", "mobile-per-card-generated.png"],
      networkRequestsAfterLoad: 0,
      consoleErrors,
      pageErrors,
    };
    console.log("PASS scenario 8 per-card copy counts", report.scenarios.perCardCopies);
    await context.close();
  }
} finally {
  await browser.close();
  await writeFile(path.join(artifacts, "report.json"), JSON.stringify(report, null, 2), "utf8");
}

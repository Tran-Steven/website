const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs/promises");
const path = require("node:path");
const next = require("next");
const { chromium } = require("playwright-core");

async function exercise(page, width) {
  const button = name => page.getByRole("button", { name, exact: true });
  const active = async name => assert.equal(await button(name).getAttribute("aria-pressed"), "true");
  const fits = async () => assert.ok(await page.evaluate(() =>
    document.documentElement.scrollWidth <= window.innerWidth && !document.querySelector("input[type=password]")));
  await page.goto("https://deploy-preview-11--cozy-licorice-364ca4.netlify.app/review?practice=study");
  await page.getByText("Possible reply 1 of 6", { exact: true }).waitFor();
  await fits();
  assert.equal(await button("Compare").isDisabled(), true);
  const shot = process.env.PRACTICE_SHOTS;
  if (shot && (width === 390 || width === 1360)) {
    const image = await page.screenshot({ animations: "disabled", fullPage: width > 800 });
    assert.ok(image.length < 2000000);
    await fs.writeFile(path.join(shot, "practice-" + width + ".png"), image, { flag: "wx" });
  }
  await button("Mark a phrase").click();
  await button("we").click();
  await button("bring").click();
  await button("Marked we can bring").waitFor();
  await button("Plausible").click();
  await button("Tentative").click();
  await button("Works well").click();
  await button("I remember, but can’t verify").click();
  await button("My preference").click();
  await button("Strong").click();
  await page.getByRole("button", { name: /Context, facts/ }).click();
  await button("Could know").click();
  await button("Follows through").click();
  await page.locator("#observation").fill("Practice note");
  await fits();
  await button("Pause").click();
  await button("Resume practice").click();
  await active("Plausible");
  await active("Tentative");
  await active("Strong");
  await page.locator("#observation").fill("A correction");
  await button("Next reply").click();
  await button("Back").click();
  await page.getByText("Earlier notes in this tab (2)").click();
  await page.getByText("Practice note", { exact: true }).waitFor();
  await button("Next reply").click();
  for (let n = 2; n <= 6; n++) await button("Skip reply").click();
  assert.equal(await page.getByText("Skipped", { exact: true }).count(), 5);
  await button("Compare").click();
  await button("Both plausible").click();
  await active("Both plausible");
  await fits();
  await button("Review notes").click();
  await page.getByText("Your observations", { exact: true }).waitFor();
  await button("Next conversation").click();
  await page.getByText("Want to grab a coffee after work?", { exact: true }).waitFor();
  assert.equal(await button("Compare").isDisabled(), true);
  assert.equal(await page.locator("#observation").inputValue(), "");
  await fits();
  assert.deepEqual(await page.evaluate(() => [window.localStorage.length, window.sessionStorage.length]), [0, 0]);
  await page.reload();
  await page.getByText("Possible reply 1 of 6", { exact: true }).waitFor();
  assert.equal(await page.locator("#observation").inputValue(), "");
}

async function main() {
  assert.ok(process.env.CHROMIUM_EXECUTABLE);
  const app = next({ dev: false, hostname: "127.0.0.1" });
  await app.prepare();
  const server = http.createServer(app.getRequestHandler());
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  let browser;
  try {
    browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE, headless: true, chromiumSandbox: true,
      args: ["--disable-background-networking", "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"] });
    const local = "http://127.0.0.1:" + server.address().port;
    for (const width of [1360, 390, 320]) {
      const page = await browser.newPage({ viewport: { width, height: width >= 800 ? 920 : 844 }, serviceWorkers: "block" });
      page.setDefaultTimeout(5000);
      let rejected = 0;
      const errors = [];
      page.on("pageerror", error => errors.push(error.name));
      await page.route("**/*", async route => {
        const url = new URL(route.request().url());
        if (url.origin !== "https://deploy-preview-11--cozy-licorice-364ca4.netlify.app" ||
            route.request().method() !== "GET" || url.pathname.startsWith("/api/")) {
          rejected++;
          return route.abort();
        }
        const response = await page.request.get(local + url.pathname + url.search, { maxRedirects: 0 });
        await route.fulfill({ response });
      });
      await exercise(page, width);
      assert.equal(rejected, 0);
      assert.deepEqual(errors, []);
      console.log("Local practice screen passed", width);
      await page.close();
    }
  } finally {
    if (browser) await browser.close();
    server.closeAllConnections();
    server.close();
    await app.close();
  }
}

main().catch(e => { console.error(e); process.exitCode = 1; });

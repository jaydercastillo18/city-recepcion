import { chromium } from "playwright";
import assert from "node:assert/strict";
(async () => {
  let b = await chromium.launch({
    executablePath: process.env.CHROMIUM,
    args: [],
  });
  try {
    const errors = [];
    let p = await b.newPage(),
      other = await b.newPage();
    p.setDefaultTimeout(15000);
    p.on("pageerror", (e) => errors.push(e.message));
    p.on("console", (m) => {
      if (m.type() === "error") errors.push(m.text().slice(0, 90));
    });
    const url = process.env.CITY || "http://127.0.0.1:3000/";
    await p.goto(url);
    await p.getByText("Explorar demostración").click();
    await p.locator('a[href="#1"]').last().click();
    await p.waitForTimeout(500);
    console.log(p.url());
    await p.locator('a[href="#1/rapida"]').click();
    const boxes = (page) =>
      page.evaluate(
        () =>
          JSON.parse(localStorage.getItem("kalihub.receiving.v1")).items[0]
            .received_boxes,
      );
    let field = p.locator("#barcode-gun-input");
    await field.fill("74000000");
    await field.press("Enter");
    await p.getByRole("button", { name: /CAJA .*REGISTRAR/i }).click();
    console.log("scan", await boxes(p));
    assert.equal(await boxes(p), 1);
    await p.reload();
    await field.waitFor();
    assert.equal(await boxes(p), 1);
    await other.goto(url);
    await other.getByText("Explorar demostración").waitFor();
    assert.equal(await boxes(other), 0);
    p.on("dialog", (d) => d.accept());
    await p.getByText("Restablecer", { exact: true }).click();
    await p.waitForTimeout(800);
    assert.equal(await boxes(p), 0);
    for (const format of ["PDF", "CSV"]) {
      const download = p.waitForEvent("download");
      await p
        .getByLabel("Descargar " + format, { exact: true })
        .first()
        .click();
      const result = await download;
      assert.ok(result.suggestedFilename().endsWith(format.toLowerCase()));
      assert.equal(await result.failure(), null);
      console.log(format, "OK");
    }
    assert.deepEqual(errors, []);
    console.log("CITY OK");
  } finally {
    await b.close();
  }
})();

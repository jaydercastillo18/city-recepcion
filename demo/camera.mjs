import { chromium } from "playwright";
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM,
  args: [
    "--use-fake-device-for-media-stream",
    "--use-fake-ui-for-media-stream",
    "--use-file-for-fake-video-capture=" + process.env.CAMERA,
  ],
});
try {
  for (const width of [1440, 390, 820]) {
    const p = await browser.newPage({ viewport: { width, height: 900 } });
    await p.goto((process.env.CITY || "http://127.0.0.1:3000/") + "#1/rapida");
    await p.waitForFunction(
      () =>
        JSON.parse(localStorage.getItem("kalihub.receiving.v1"))?.items[0]
          .received_boxes === 1,
      null,
      { timeout: 12000 },
    );
    console.log("CODE128 OK", width);
    await p.screenshot({
      path: process.env.CAPTURES + "/" + width + "-city-1-rapida.png",
    });
    await p.close();
  }
} finally {
  await browser.close();
}

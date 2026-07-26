import { expect, test } from "bun:test"
import { testRender } from "@opentui/solid"
import { EmptyBorder } from "../src/ui/border"

test("paints a bottom-only border in a one-row box", async () => {
  const app = await testRender(
    () => <box width={5} height={1} border={["bottom"]} customBorderChars={{ ...EmptyBorder, horizontal: "▀" }} />,
    { width: 5, height: 1 },
  )

  try {
    await app.renderOnce()
    expect(app.captureCharFrame().trimEnd()).toBe("▀▀▀▀▀")
  } finally {
    app.renderer.destroy()
  }
})

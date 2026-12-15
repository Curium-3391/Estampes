// present_visual({blank}) opens a new blank canvas; upload:true stays the image-upload page.
import test from "node:test";
import assert from "node:assert/strict";
import { startStack } from "./helpers/widget-host.js";

test("present_visual blank opens a blank canvas, optionally with marks; upload stays the upload page", async () => {
  const stack = await startStack({ cas: false });
  try {
    const plain = await stack.call("present_visual", { blank: {} });
    assert.ok(!plain.isError, plain.content?.[0]?.text);
    assert.ok(plain.structuredContent.imageId, "a blank canvas has an imageId");
    assert.notEqual(plain.structuredContent.awaitingUpload, true);

    const image = await stack.call("present_visual", { blank: { kind: "image", background: "paper", width: 800, height: 600 } });
    assert.ok(!image.isError, image.content?.[0]?.text);
    assert.match(image.structuredContent.imageId, /^img:/);
    assert.equal(image.structuredContent.width, 800);

    const marked = await stack.call("present_visual", { blank: { kind: "image" }, annotations: [{ id: "m1", type: "point", x: 0.5, y: 0.5, label: "A" }] });
    assert.ok(!marked.isError, marked.content?.[0]?.text);
    assert.ok(JSON.stringify(marked.structuredContent).includes("m1"));

    const both = await stack.call("present_visual", { blank: {}, upload: true });
    assert.equal(both.isError, true);
    const withId = await stack.call("present_visual", { blank: {}, imageId: image.structuredContent.imageId });
    assert.equal(withId.isError, true);

    const up = await stack.call("present_visual", { upload: true });
    assert.equal(up.structuredContent.awaitingUpload, true);
  } finally { await stack.close(); }
});

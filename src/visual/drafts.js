// Marks the person has drawn on a canvas and not sent to the AI yet. They are
// kept so that closing the card loses nothing, apart from the canvas itself:
// the AI does not see them until they are sent.
//
// All canvases share one record, so drafts cost the store one document. Without
// a record store (the legacy file store) they are kept in memory only.
const ID = "dr:000000000000", SCHEMA = "estampes.drafts/1";
const MAX_CANVASES = 40, MAX_CHARS = 400_000;

export function createDrafts(records) {
  let memory = {}, tail = Promise.resolve();
  const read = async () => (records() ? (await records().read("draft", ID))?.images ?? {} : memory);
  return {
    async get(imageId) {
      await tail;
      return (await read())[imageId] ?? [];
    },
    // Replaces one canvas's drafts. One change at a time: two cards may save.
    set(imageId, marks) {
      const run = tail.then(async () => {
        const images = { ...(await read()) };
        if (!marks.length && !images[imageId]) return;
        delete images[imageId]; // back in as the newest
        if (marks.length) images[imageId] = marks;
        // The oldest canvases give way first.
        const keys = Object.keys(images);
        while (keys.length && (keys.length > MAX_CANVASES || JSON.stringify(images).length > MAX_CHARS)) delete images[keys.shift()];
        if (marks.length && !images[imageId]) throw new Error("These unsent marks are too large to keep; send them or draw fewer points");
        if (records()) await records().write("draft", ID, { id: ID, schema: SCHEMA, images });
        else memory = images;
      });
      tail = run.catch(() => {});
      return run;
    },
  };
}

export const OBJECT_SHEETS = {
  clusters: "Clusters",
  networks: "Networks",
  models: "Models",
  devices: "Devices",
  ports: "Ports",
  links: "Links",
  pools: "Pools",
  groups: "Groups",
  batchRules: "BatchRules",
};
export function writeObjectWorkbook(xlsx, model, name) {
  const book = xlsx.utils.book_new();
  for (const [key, title] of Object.entries(OBJECT_SHEETS)) {
    const rows = (model[key] ?? []).map((row) =>
      Object.fromEntries(
        Object.entries(row).map(([field, value]) => [
          field,
          Array.isArray(value) ? value.join(",") : value,
        ]),
      ),
    );
    xlsx.utils.book_append_sheet(book, xlsx.utils.json_to_sheet(rows), title);
  }
  if (model.faultDevices?.length)
    xlsx.utils.book_append_sheet(
      book,
      xlsx.utils.json_to_sheet(model.faultDevices.map((id) => ({ id }))),
      "Faults",
    );
  xlsx.writeFile(book, name);
}

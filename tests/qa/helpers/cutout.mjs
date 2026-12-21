// These two lazy previews can arrive after the recovery test starts watching
// requests. Match the full URL so a query carrying file data still fails.
export function isCutoutPreview(request, origin) {
  return request.method() === "GET" && request.resourceType() === "image" &&
    (request.url() === origin + "/examples/studio.webp" ||
     request.url() === origin + "/examples/studio-cutout.webp");
}

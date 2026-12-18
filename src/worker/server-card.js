import registry from "../../server.json" with { type: "json" };

// Experimental discovery: https://github.com/modelcontextprotocol/ext-server-card/blob/main/docs/discovery.md
// Advertise the hosted transport alongside the local npm stdio package. Clients list tools and resources after connecting.
const { name, title, description, version, repository, websiteUrl, icons, remotes, packages } = registry;
const { type, url } = remotes.find((remote) => remote.type === "streamable-http");

export const serverCard = {
  $schema: "https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json",
  name,
  title,
  description,
  version,
  repository,
  websiteUrl,
  ...(Array.isArray(icons) && icons.length ? { icons } : {}),
  remotes: [{ type, url }],
  ...(Array.isArray(packages) && packages.length ? { packages } : {}),
};

export const aiCatalog = {
  specVersion: "1.0",
  entries: [
    {
      identifier: `urn:air:${new URL(websiteUrl).hostname}:mcp:${name.split("/")[1]}`,
      type: "application/mcp-server-card+json",
      url: `${url}/server-card`,
    },
  ],
};

export const serverCardJson = JSON.stringify(serverCard);
export const aiCatalogJson = JSON.stringify(aiCatalog);

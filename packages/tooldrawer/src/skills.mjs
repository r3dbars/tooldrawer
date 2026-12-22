import files from "./skills.generated.json" with { type: "json" };

export const skills = files.map(({name, description, digest, text}) => {
  const uri = "skill://tooldrawer/" + name + "/SKILL.md";
  return {
    uri, frontmatter: {name, description},
    resources: [{uri, digest, size: new TextEncoder().encode(text).length}],
  };
});
export const skillList = { resultType: "complete", skills };
export const skillByUri = new Map(skills.map((skill, i) => [
  skill.uri, { skill, content: { uri: skill.uri, mimeType: "text/markdown", text: files[i].text } },
]));

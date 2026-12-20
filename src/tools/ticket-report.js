// Support Ticket's report, shared by the panel and the benchmark. Each section is one
// screenshot's text after the person's edits, in the order they chose.

// Lines that describe a failure go under Observed.
export const errorLines = (steps) => steps.join("\n").split("\n").filter((s) => /error|fail|exception|denied|timeout/i.test(s));

export function ticketReport(sections) {
  const steps = sections.map((text, i) => i + 1 + ". " + text);
  const errors = errorLines(steps);
  return { errors, text: "Steps to reproduce\n" + steps.join("\n\n") + "\n\nObserved\n" + errors.join("\n") + "\n\nExpected\n" };
}

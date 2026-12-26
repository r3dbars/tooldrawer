import test from "node:test";
import assert from "node:assert/strict";
import { scoreEvidence } from "./evidence.mjs";

export function registerRowLabelTests(setup) {
  test("row labels score only complete aligned CSV suggestions against independent JSON answers", t => {
    const { put } = setup(t);
    const records = ['"a, ""b""",Red', '"two\nlines",Blue', "c,", "d,", "e,", "f,", "g,"];
    const answers = [[2, "Red"], [3, "Blue"], [4, "Red"], [5, "Blue"], [6, "Red"]];
    const table = predictions => ["Item,Class,Suggested Class,Confidence",
      ...records.map((row, i) => row + "," + (predictions[i - 2] ?? ","))].join("\n");
    const valid = table(["Red,80%", "Blue,100%", "Red,77%", "Blue,90%", "Blue,79%"]);
    const c = { scorer: "row-labels", input: put("in.csv", ["Item,Class", ...records].join("\r\n")),
      expected: put("reference.json", answers), modelOff: put("off.csv", table(Array(5).fill("Red,61%"))) };
    const good = put("out.csv", valid);
    const { controls, scores } = scoreEvidence(c, good);
    assert.equal(controls[0].accuracy, 0.6);
    assert.deepEqual([scores[0].accuracy, scores[0].sure, scores[0].sureRight], [0.8, 3, 3]);
    for (const bad of ["", "  ", "Item,Class", JSON.stringify(answers), valid + "\nextra,,,", valid.slice(0, valid.lastIndexOf("\n")),
      valid.replace("c,,", "c,Red,"), valid.replace("Class,Confidence", "Thing,Confidence"), valid.replace("Red,,", "Red,Red,95%"),
      valid.replace("c,,", "d,,"), valid.replace("Blue,79%", "Blue,80%"), valid.replace("Blue,90%", "Red,50%"),
      valid.replace("Red,77%", "Green,77%"), valid.replace("Red,77%", "=1+2,77%"), valid.replace("Red,77%", ",77%"),
      valid.replace('"two', 'bad"two'), valid.replace('lines"', 'lines"x'), valid.replace('lines"', 'lines'),
      ...["", "NaN", "101%", "-1%", "80", "89%oops", "Checked"].map(value => valid.replace("77%", value))]) {
      assert.throws(() => scoreEvidence(c, put("bad", bad)));
    }
    for (const refs of [[], {}, answers.slice(1), [...answers, answers[0]], [[1, "Red"], ...answers],
      [[2, "Green"], ...answers.slice(1)], [["2", "Red"], ...answers.slice(1)], [[2, "Red", 1], ...answers.slice(1)]]) {
      assert.throws(() => scoreEvidence({ ...c, expected: put("bad.json", refs) }, good));
    }
    assert.throws(() => scoreEvidence({ ...c, modelOff: put("passing", valid) }, good), /also passes/);
    assert.throws(() => scoreEvidence({ ...c, modelOff: put("junk", "not a table") }, good));
    assert.throws(() => scoreEvidence(c, good, put("other", valid.replace("79%", "70%"))), /Cross-surface/);
  });

  test("row labels preserve quoted line endings independently of CSV record separators", t => {
    const { put } = setup(t);
    const fields = ['"a, ""b""\r\nc"', '"a, ""b""\nc"', '"a, ""b""\rc"'];
    const input = items => ["Item,Class", "x,A", "y,B", ...items.map(item => item + ",")];
    const output = (items, label = "B") => ["Item,Class,Suggested Class,Confidence",
      "x,A,,", "y,B,,", ...items.map(item => item + ",," + label + ",90%")];
    const c = { scorer: "row-labels", input: put("in.csv", input(fields).join("\r\n")),
      expected: put("answers.json", [[2, "B"], [3, "B"], [4, "B"]]),
      modelOff: put("off.csv", output(fields, "A").join("\r")) };
    const good = put("out.csv", output(fields).join("\n"));
    const result = scoreEvidence(c, good);
    assert.equal(result.scores[0].right, 3);
    for (const separator of ["\r", "\n", "\r\n"]) {
      const exported = put("terminated.csv", output(fields).join(separator) + separator);
      assert.equal(scoreEvidence(c, exported).scores[0].right, 3);
    }
    // Fixture keys historically ignore newline style, even inside quoted cells.
    const lf = fields.map(() => fields[1]);
    const normalized = { ...c, input: put("lf.csv", input(lf).join("\n")),
      modelOff: put("lf-off.csv", output(lf, "A").join("\n")) };
    assert.equal(scoreEvidence(normalized, put("lf-out.csv", output(lf).join("\n"))).input, result.input);
    for (const [i, field] of fields.entries()) {
      for (const replacement of fields) {
        if (replacement === field) continue;
        const bad = put("duplicate.csv", output(fields.with(i, replacement)).join("\n"));
        assert.throws(() => scoreEvidence(c, bad), /Source row changed/);
      }
    }
    assert.throws(() => scoreEvidence({ ...c, modelOff: normalized.modelOff }, good), /Source row changed/);
  });
}

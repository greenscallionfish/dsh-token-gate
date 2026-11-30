// Golden test: the published example from the `deepseek_tokenizer` PyPI package
// (independent implementation, same vocab) must match our ids exactly.
import { prepareTokenizer, getTokenizer } from "../src/api.js";

await prepareTokenizer({ onStatus: (m) => console.error(m) });
const tk = getTokenizer();

const text = "Hello! 毕老师！1 + 1 = 2 ĠÑĤÐ²ÑĬÑĢ";
const expected = [
  19923, 3, 223, 5464, 5008, 1175, 19, 940, 223, 19, 438, 223, 20, 6113, 257, 76589, 131, 100,
  76032, 1628, 76589, 131, 108, 76589, 131, 98,
];
const actual = tk.encode(text);

const same = actual.length === expected.length && actual.every((v, i) => v === expected[i]);
console.log("text    :", text);
console.log("expected:", expected.join(","));
console.log("actual  :", actual.join(","));
console.log(same ? "RESULT  : PASS (exact id match)" : "RESULT  : FAIL");

let firstDiff = -1;
for (let i = 0; i < Math.min(actual.length, expected.length); i++) {
  if (actual[i] !== expected[i]) {
    firstDiff = i;
    break;
  }
}
if (firstDiff >= 0) {
  console.log(`first diff at index ${firstDiff}: expected ${expected[firstDiff]}, got ${actual[firstDiff]}`);
  console.log("prefix pieces:", JSON.stringify(tk.encode(text.slice(0, 0))));
}

process.exitCode = same ? 0 : 1;

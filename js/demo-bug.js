/* Unfold v2 demo: an off-by-one bug in a cart total, found, fixed and refactored. Code layout. */
(function () {
  const FILE = "cart.js", LANG = "javascript";
  const CALL = "total([{price: 5}, {price: 7}, {price: 3}])";

  /* Every stage of the file, complete, 2-space indentation. */
  const SKELETON = [
    "function total(items) {",
    "  let sum = 0;",
    "  return sum;",
    "}"
  ].join("\n");

  const BUGGY = [
    "function total(items) {",
    "  let sum = 0;",
    "  for (let i = 0; i <= items.length; i++) {",
    "    sum += items[i].price;",
    "  }",
    "  return sum;",
    "}"
  ].join("\n");

  const FIXED = [
    "function total(items) {",
    "  let sum = 0;",
    "  for (let i = 0; i < items.length; i++) {",
    "    sum += items[i].price;",
    "  }",
    "  return sum;",
    "}"
  ].join("\n");

  const REDUCED = [
    "function total(items) {",
    "  return items.reduce((sum, item) => sum + item.price, 0);",
    "}"
  ].join("\n");

  const LOOP_LINE = 3;
  const walk = hot => ({show: {type: "flow", id: "walk", nodes: ["i = 0", "i = 1", "i = 2", "i = 3"], hot: hot}});
  const running = hot => {
    const b = {type: "flow", id: "sum", nodes: ["0", "5", "12", "15"]};
    if (hot != null) b.hot = hot;
    return {show: b};
  };

  window.Unfold.demos.push({
    kind: "Bug",
    title: "Why the cart total crashes",
    beats: [
      /* ---------- 1. The crash ---------- */
      {
        chapter: "The crash",
        say: "Let's total a shopping cart. We start a sum at zero and hand it back at the end.",
        do: [
          {show: {type: "title", id: "title", text: "Why the cart total crashes", sub: "One character, one TypeError"}},
          {edit: {to: SKELETON, file: FILE, lang: LANG}}
        ]
      },
      {
        say: "Now a loop visits every item and adds its price. Read the loop line closely. One character in it is wrong.",
        do: [
          {show: {type: "text", id: "cart", text: "The cart is an array. Each item has a `price`."}},
          {edit: {to: BUGGY, file: FILE, lang: LANG}}
        ]
      },
      {
        say: "Three items, five plus seven plus three. We expect fifteen, and instead the console throws a TypeError.",
        do: [
          {run: CALL},
          {show: {type: "callout", id: "crash", tone: "bad", text: "TypeError: Cannot read properties of undefined (reading 'price')"}}
        ]
      },

      /* ---------- 2. The cause ---------- */
      {
        chapter: "The cause",
        say: "Arrays count from zero. Three items sit at indexes zero, one and two, so the last index is always length minus one.",
        do: [
          {mark: [LOOP_LINE]},
          {show: {type: "chips", id: "items", items: ["items[0]", "items[1]", "items[2]"]}}
        ]
      },
      {
        say: "Follow the counter. It starts at zero and keeps going while it is less than or equal to the length, which is three.",
        do: [walk(0), walk(1), walk(2)]
      },
      {
        say: "So the loop runs a fourth time. Nothing lives at index three, JavaScript hands back undefined, and undefined has no price.",
        do: [
          walk(3),
          {show: {type: "text", id: "why", text: "`items[3]` is `undefined`, so `items[3].price` throws."}}
        ]
      },

      /* ---------- 3. The fix ---------- */
      {
        chapter: "The fix",
        say: "The fix is one character. Drop the equals sign, and the loop stops at index two, the last real item.",
        do: [
          {edit: {to: FIXED, file: FILE, lang: LANG}},
          {mark: []},
          {show: {type: "compare", id: "diff", mono: true,
                  left: {label: "Before", text: "i <= items.length"},
                  right: {label: "After", text: "i < items.length"}}}
        ]
      },
      {
        say: "Same cart, same call. This time the console answers fifteen, and nothing blows up.",
        do: [
          {run: CALL},
          {show: {type: "big", id: "answer", value: "15", label: "5 + 7 + 3"}}
        ]
      },

      /* ---------- 4. Refactor ---------- */
      {
        chapter: "Refactor",
        say: "Better still, remove the counter. Reduce walks the array for us and carries the running sum from item to item.",
        do: [
          {edit: {to: REDUCED, file: FILE, lang: LANG}},
          {show: {type: "text", id: "acc", text: "`sum` starts at `0` and grows with each item:"}},
          running(0)
        ]
      },
      {
        say: "Run it once more. Still fifteen, and now there is no index left to get wrong.",
        do: [
          {run: CALL},
          running(3)
        ]
      },
      {
        say: "Here is the rule of thumb. When a loop touches length, check its very last trip. Off by one hides at the edges.",
        do: [
          {show: {type: "callout", id: "rule", tone: "good", text: "The last index is length - 1. Loop while i < length, or let reduce do the counting."}}
        ]
      },
      {
        say: "Your turn. Pause, break it again and press Run. If the result puzzles you, ask why.",
        do: [
          {show: {type: "text", id: "try", text: "**Try it:** pause, delete `, 0` and press **Run**."}}
        ]
      }
    ]
  });
})();

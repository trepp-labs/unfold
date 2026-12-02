/* Unfold v2 demo: maths. Solve x^2 - 5x + 6 = 0 by factoring (board layout). */
(function () {
  const HEAD = ["Pair", "Product", "Sum"];
  const ROWS = [
    ["1 and 6", "6", "7"],
    ["2 and 3", "6", "5"],
    ["−1 and −6", "6", "−7"],
    ["−2 and −3", "6", "−5"]
  ];
  const pairs = hot => {
    const b = { type: "table", id: "pairs", head: HEAD, rows: ROWS };
    if (hot != null) b.hot = hot;
    return { show: b };
  };

  const SHAPE = { tex: "(x + a)(x + b)", note: "the shape we want" };
  const EXPANDED = { tex: "= x^2 + (a + b)\\,x + ab", note: "multiply out" };
  const MATCH = { tex: "a + b = -5, \\qquad ab = 6", note: "match x^2 - 5x + 6" };

  const START = "x^2 - 5x + 6 = 0";
  const FACTORED = { tex: "(x - 2)(x - 3) = 0", note: "factored" };
  const ZERO = { tex: "A \\cdot B = 0 \\;\\Rightarrow\\; A = 0 \\ \\text{or} \\ B = 0", note: "zero-product property" };

  window.Unfold.demos.push({
    kind: "Maths",
    title: "Solve a quadratic by factoring",
    beats: [
      /* 1. The idea */
      {
        chapter: "The idea",
        say: "Here is a quadratic equation. We want every value of x that makes the left side come out to zero.",
        do: [
          { show: { type: "title", id: "title", text: "Solve a quadratic by factoring", sub: "No formula needed, just two well-chosen numbers" } },
          { show: { type: "math", id: "eq", lines: ["x^2 - 5x + 6 = 0"] } }
        ]
      },
      {
        say: "The plan is to rewrite it as two brackets multiplied together. We just do not know the two numbers yet.",
        do: [
          { show: { type: "math", id: "idea", lines: [SHAPE] } }
        ]
      },
      {
        say: "Multiply the brackets out and watch where a and b land. Their sum sits beside x, and their product stands alone.",
        do: [
          { show: { type: "math", id: "idea", lines: [SHAPE, EXPANDED] } }
        ]
      },
      {
        say: "Now line that up with our equation. We need two numbers that add to negative five and multiply to six.",
        do: [
          { show: { type: "math", id: "idea", lines: [SHAPE, EXPANDED, MATCH] } }
        ]
      },

      /* 2. The search */
      {
        chapter: "The search",
        say: "Start with the product, because very few whole number pairs multiply to six. There are only four to test.",
        do: [
          { show: { type: "math", id: "goal", lines: [{ tex: "ab = 6, \\qquad a + b = -5", note: "the target" }] } },
          pairs()
        ]
      },
      {
        say: "One and six give the right product, but they add up to seven. That is nowhere near negative five.",
        do: [pairs(0)]
      },
      {
        say: "Two and three are closer. The size is right, but the sign is wrong, and that is a strong hint.",
        do: [pairs(1)]
      },
      {
        say: "Two negatives still multiply to a positive, so flip both signs. Negative two and negative three hit both targets.",
        do: [
          pairs(3),
          { show: { type: "callout", id: "found", tone: "good", text: "Found them: a = −2 and b = −3." } }
        ]
      },

      /* 3. Factor and solve */
      {
        chapter: "Factor and solve",
        say: "Drop those two numbers into the brackets. It is the same equation as before, only now written as a product.",
        do: [
          { show: { type: "math", id: "factor", lines: [START, FACTORED] } }
        ]
      },
      {
        say: "Here is why a product helps. If two things multiply to zero, at least one of them has to be zero.",
        do: [
          { show: { type: "math", id: "factor", lines: [START, FACTORED, ZERO] } }
        ]
      },
      {
        say: "So each bracket gets its turn at being zero. That leaves two tiny equations, and each takes a single step.",
        do: [
          { show: { type: "compare", id: "cases",
            left: { label: "First bracket is zero", text: "x − 2 = 0, so x = 2" },
            right: { label: "Second bracket is zero", text: "x − 3 = 0, so x = 3" } } }
        ]
      },

      /* 4. Check and answer */
      {
        chapter: "Check and answer",
        say: "Never trust a root you have not tested. Put two back into the original equation and see what comes out.",
        do: [
          { show: { type: "math", id: "check", lines: [
            { tex: "2^2 - 5 \\cdot 2 + 6", note: "substitute x = 2" },
            { tex: "= 4 - 10 + 6", note: "work it out" },
            { tex: "= 0", note: "it checks" }
          ] } }
        ]
      },
      {
        say: "Three passes the same test, so the equation has two solutions. This recipe works whenever a quadratic factors neatly.",
        do: [
          { show: { type: "big", id: "answer", value: "x = 2 or x = 3", label: "Solutions" } },
          { show: { type: "callout", id: "recipe", tone: "good", text: "Recipe for x² + bx + c = 0: find two numbers that multiply to c and add to b, write the two brackets, then set each bracket to zero." } }
        ]
      }
    ]
  });
})();

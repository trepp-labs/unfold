(function () {
  var FLOW = ["Vinegar + mustard", "Oil in a thin stream", "Creamy emulsion"];
  var STEPS = [
    "Whisk the vinegar, mustard and salt together",
    "Add the oil in a thin stream, whisking all the time",
    "Stop when it turns creamy and opaque",
    "Taste and adjust"
  ];

  function flow(hot) {
    return { show: { type: "flow", id: "emulsion", nodes: FLOW, hot: hot } };
  }
  function steps(hot) {
    return { show: { type: "list", id: "steps", ordered: true, items: STEPS, hot: hot } };
  }
  function cue(text) {
    return { show: { type: "text", id: "cue", text: text } };
  }

  window.Unfold.demos.push({
    kind: "Recipe",
    title: "A vinaigrette that holds",
    beats: [
      /* 1. The promise */
      {
        chapter: "The promise",
        say: "Most homemade dressings split back into oil and vinegar before they reach the table. This one stays together.",
        do: [
          { show: { type: "title", id: "hook", text: "A vinaigrette that holds", sub: "Four ingredients, two minutes, one small trick" } }
        ]
      },
      {
        say: "Here is everything you need. It makes enough to dress a big bowl of leaves for four.",
        do: [
          { show: { type: "chips", id: "need", items: ["3 tbsp olive oil", "1 tbsp vinegar", "1 tsp Dijon mustard", "A pinch of salt"] } }
        ]
      },
      {
        say: "Learn the ratio and you can forget the recipe. It works for one salad or for a whole jar.",
        do: [
          { show: { type: "big", id: "ratio", value: "3 : 1", label: "oil to acid: 3 tbsp oil to 1 tbsp vinegar" } }
        ]
      },

      /* 2. Why it splits */
      {
        chapter: "Why it splits",
        say: "Vinegar is mostly water, and oil will not dissolve in water. So the vinegar gets a helper before any oil goes in.",
        do: [
          { show: { type: "text", id: "why", text: "Oil and vinegar **do not mix** on their own. Shake them and the oil floats back to the top within minutes." } },
          flow(0)
        ]
      },
      {
        say: "A thin stream lets the whisk break the oil into tiny droplets, and the mustard wraps each one as it forms.",
        do: [
          { show: { type: "text", id: "why", text: "**Mustard is the emulsifier.** It coats each tiny oil droplet, so the droplets cannot merge back together." } },
          flow(1)
        ]
      },
      {
        say: "Thousands of coated droplets now hang in the vinegar. The dressing holds through the meal, not just for a minute.",
        do: [
          flow(2),
          { show: { type: "callout", id: "look", text: "Suspended droplets scatter light. That is why a good emulsion looks pale and opaque, not clear." } }
        ]
      },

      /* 3. The method */
      {
        chapter: "The method",
        say: "Salt goes in first because it dissolves in vinegar but never in oil. Ten seconds of whisking does it.",
        do: [
          steps(0),
          cue("**Look for:** no grains of salt left in the bowl.")
        ]
      },
      {
        say: "Begin with a few drops, then pour a stream as thin as string. A damp cloth under the bowl keeps it still.",
        do: [
          steps(1),
          cue("**Look for:** each drizzle of oil vanishing before you add more.")
        ]
      },
      {
        say: "The whole pour takes about a minute. Once no beads of oil float on top, put the whisk down.",
        do: [
          steps(2),
          cue("**Look for:** a pale, glossy dressing that coats the back of a spoon.")
        ]
      },
      {
        say: "Trust your tongue over the measurements, because vinegars differ a lot in strength.",
        do: [
          steps(3),
          cue("**Too sharp?** Whisk in a little more oil. **Too flat?** A few drops of vinegar or a pinch of salt.")
        ]
      },

      /* 4. Rescue and finish */
      {
        chapter: "Rescue and finish",
        say: "If it turns greasy and streaky, the oil went in too fast. Nothing is wasted, and the fix takes thirty seconds.",
        do: [
          { show: { type: "callout", id: "rescue", tone: "warn", text: "Split dressing? Whisk in 1 tsp water or a little more mustard, then keep whisking until it comes back together." } }
        ]
      },
      {
        say: "Once the base holds, change one thing at a time. Every version keeps three parts oil to one part acid.",
        do: [
          {
            show: {
              type: "table",
              id: "vary",
              head: ["Variation", "What changes", "What you get"],
              rows: [
                ["Lemon", "1 tbsp lemon juice in place of the vinegar", "Brighter and fresher"],
                ["Honey", "Add 1/2 tsp honey with the mustard", "Softer, less sharp"],
                ["Shallot", "Add 1 tbsp finely chopped shallot to the vinegar", "A sweet bite and some texture"]
              ]
            }
          }
        ]
      },
      {
        say: "A spoonful always tastes too sharp. On a leaf it tastes the way it will in the salad, so that is the honest test.",
        do: [
          { show: { type: "callout", id: "finish", tone: "good", text: "Taste it on a leaf, not a spoon. Adjust the salt last." } }
        ]
      }
    ]
  });
})();

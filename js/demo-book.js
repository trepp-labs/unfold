(function () {
  window.Unfold.demos.push({
    kind: "Book",
    title: "Who is telling Frankenstein?",
    beats: [
      /* ---------- 1. The surprise ---------- */
      {
        chapter: "The surprise",
        say: "Ask who tells this story and most people say the scientist. That is only a third of the answer.",
        do: [
          { show: { type: "title", id: "hook", text: "Who is telling Frankenstein?", sub: "Mary Shelley's novel, first published in 1818" } }
        ]
      },
      {
        say: "Three different voices tell it, and each one speaks from inside the voice before.",
        do: [
          { show: { type: "text", id: "hook-claim", text: "The novel has **three narrators**. It is a story inside a story inside a story." } },
          { show: { type: "chips", id: "hook-voices", items: ["A ship's captain", "A scientist", "The being he made"] } }
        ]
      },

      /* ---------- 2. The frames ---------- */
      {
        chapter: "The frames",
        say: "Start at the outside. The book opens as letters home from a ship heading into the Arctic.",
        do: [
          { show: { type: "nest", id: "frames", layers: ["Walton's letters", "Victor's account", "The Creature's tale"], hot: 0 } },
          { show: { type: "text", id: "frame-note", text: "**Captain Robert Walton** writes to his sister, Margaret Saville, in England. His crew pulls a half-frozen stranger off the ice." } }
        ]
      },
      {
        say: "Step one frame in. The stranger is Victor Frankenstein, and he tells Walton how he got there.",
        do: [
          { show: { type: "nest", id: "frames", layers: ["Walton's letters", "Victor's account", "The Creature's tale"], hot: 1 } },
          { show: { type: "text", id: "frame-note", text: "**Victor Frankenstein** tells Walton his history: as a student he made a living being, then abandoned it the moment it woke." } }
        ]
      },
      {
        say: "One frame deeper. High on an Alpine glacier, the Creature finds Victor and asks to be heard.",
        do: [
          { show: { type: "nest", id: "frames", layers: ["Walton's letters", "Victor's account", "The Creature's tale"], hot: 2 } },
          { show: { type: "text", id: "frame-note", text: "**The Creature** tells Victor his own story: he learned to speak and read by secretly watching a family, sought company, and was driven away." } }
        ]
      },
      {
        say: "That tale sits at the centre of the book. Then the story climbs back out, and Walton has the last word.",
        do: [
          { show: { type: "flow", id: "path", nodes: ["Walton", "Victor", "The Creature", "Victor", "Walton"], hot: 2 } }
        ]
      },

      /* ---------- 3. Two versions ---------- */
      {
        chapter: "Two versions",
        say: "Here is why the frames matter. The same events sound very different depending on who is speaking.",
        do: [
          {
            show: {
              type: "compare",
              id: "versions",
              left: { label: "As Victor tells it", text: "He gives life to a being, is horrified by what he sees, and flees. It comes back as a killer who destroys the people he loves." },
              right: { label: "As the Creature tells it", text: "He wakes alone, with no one to explain the world. He teaches himself language, asks for kindness, and meets fear and blows." }
            }
          }
        ]
      },
      {
        say: "They mostly agree on what happened. Where they part is on the question of blame.",
        do: [
          { show: { type: "text", id: "versions-note", text: "Neither account is simply false. The Creature admits to killing. Victor admits he ran from what he made." } }
        ]
      },
      {
        say: "Now trace how the Creature's words reach you. He never speaks to the reader directly.",
        do: [
          { show: { type: "flow", id: "relay", nodes: ["The Creature", "Victor", "Walton", "You"], hot: 0 } }
        ]
      },
      {
        say: "Walton even says Victor read over his notes and corrected them. The storyteller edited his own record.",
        do: [
          { show: { type: "flow", id: "relay", nodes: ["The Creature", "Victor", "Walton", "You"], hot: 2 } },
          { show: { type: "list", id: "hands", items: ["**Victor's story** reaches us second-hand, through Walton's letters", "**The Creature's story** reaches us third-hand, through Victor, then Walton"], hot: 1 } }
        ]
      },

      /* ---------- 4. Who to trust ---------- */
      {
        chapter: "Who to trust",
        say: "So who do you believe? Shelley never appoints a neutral voice to settle it for you.",
        do: [
          { show: { type: "callout", id: "trust", tone: "warn", text: "No narrator stands outside the story. Each has something to explain or excuse, so many readers weigh every account instead of trusting just one." } }
        ]
      },
      {
        say: "Take one question with you as you read. It works on every page, whoever happens to be talking.",
        do: [
          { show: { type: "text", id: "question", text: "**A question to carry:** when someone is called a monster, who is speaking, and who are they trying to convince?" } }
        ]
      },
      {
        say: "Keep the shape in your head and the book opens up. You are always reading someone's version.",
        do: [
          { show: { type: "big", id: "sum", value: "3 narrators", label: "one story, nested like boxes" } }
        ]
      }
    ]
  });
})();

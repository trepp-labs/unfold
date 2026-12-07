(function () {
  const title = "Inside a Sun-like star";
  const parts = [
    {id: "core", label: "Core", detail: "Hydrogen fuses into helium, releasing energy."},
    {id: "radiative", label: "Radiative zone", detail: "Light is absorbed and re-emitted as energy works outward."},
    {id: "convection", label: "Convection zone", detail: "Hot plasma rises and cooler plasma sinks."},
    {id: "photosphere", label: "Photosphere", detail: "Most of the visible light escapes from this thin layer."}
  ];
  const diagram = (hot, focusDetail = false) => ({show: {type: "diagram", id: "star-cutaway", title, parts, hot, focusDetail}});

  window.Unfold.starLesson = {
    kind: "Science",
    title: "How does a star shine?",
    beats: [
      {
        chapter: "From core to sunlight",
        say: "Deep inside a Sun-like star, gravity squeezes hydrogen so tightly that the core gets hot enough for fusion. Hydrogen nuclei combine to form helium and release energy.",
        do: [diagram("core")]
      },
      {
        say: "That energy works outward through the radiative zone, where light is absorbed and re-emitted over and over. Farther out, rising hot plasma and sinking cool plasma carry energy toward the surface.",
        do: [diagram("radiative")]
      },
      {
        say: "At the photosphere, the visible surface of the star, most of the visible light escapes into space. That is the light we see from the Sun.",
        do: [diagram("photosphere")]
      }
    ]
  };

  // Each stage isolates one way energy is made, transferred, or emitted.
  window.Unfold.sunlightLesson = {
    kind: "Science",
    title: "From fusion to sunlight",
    questions: [
      "Why does fusion happen in the core?",
      "Why can’t light travel straight through this layer?",
      "Why does the cooler plasma sink?",
      "Why can light escape from the photosphere?"
    ],
    beats: [
      {
        chapter: "Follow the energy",
        say: "Start at the center. Gravity compresses the gas until hydrogen nuclei can fuse. This is where the Sun releases its energy.",
        do: [diagram("core", true)]
      },
      {
        say: "One layer out, radiation carries the energy. It is absorbed and re-emitted many times, so its path outward is indirect.",
        do: [diagram("radiative", true)]
      },
      {
        say: "Nearer the surface, the transfer changes. Hot plasma rises, gives up energy, cools, and sinks again.",
        do: [diagram("convection", true)]
      },
      {
        say: "At the thin visible surface, energy escapes as light. Trace the route back from the surface to the layer that made the energy.",
        do: [diagram("photosphere", true)]
      }
    ]
  };
})();

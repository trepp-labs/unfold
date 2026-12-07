window.Unfold.setupNewQuestion = function (getSample, buildState, pause, openLesson) {
  const byId = id => document.getElementById(id);
  const dialog = byId("ufNewDialog"), form = byId("ufNewForm");
  const field = byId("ufNewText"), answer = byId("ufNewAnswer");
  const count = byId("ufNewCount"), wait = byId("ufNewWait");
  const button = form.querySelector("button");
  const theme = byId("ufTheme");
  const loopback = /^(localhost|127(?:\.\d+){3})$/i.test(location.hostname);
  // Desktop Unfold takes up to 14,000 characters of prompt; the rest of it is the lesson format.
  const prompt = window.Unfold.generation.prompt;
  field.maxLength = 14000 - prompt("").length;
  try {
    const saved = localStorage.getItem("unfold.theme");
    if (Array.from(theme.options).some(option => option.value === saved)) theme.value = saved;
  } catch {}
  document.documentElement.dataset.theme = theme.value;
  theme.onchange = () => {
    document.documentElement.dataset.theme = theme.value;
    try { localStorage.setItem("unfold.theme", theme.value); } catch {}
  };
  function showCount() {
    const left = field.maxLength - field.value.length;
    count.hidden = left > 1000;
    count.textContent = left ? left.toLocaleString() + " characters left." :
      "Character limit reached. Longer text is cut off here.";
  }
  field.addEventListener("input", showCount);
  let opening = 0, clock;
  function stopClock() {
    clearInterval(clock);
    wait.hidden = true;
  }
  const plain = message => Object.assign(new Error(message), {plain: true});
  let displayedState;
  function refreshAvailability() {
    const state = buildState();
    if (!dialog.open || state === displayedState) return;
    displayedState = state;
    form.hidden = state !== "ready";
    answer.textContent = "";
    if (state === "ready") {
      field.focus();
    } else if (state === "checking") {
      answer.textContent = "Checking whether this computer can build a lesson…";
    } else if (state === "local-unavailable") {
      answer.textContent = "Lesson building needs Claude Code on this Mac. You can still play the built-in lessons.";
    } else if (!loopback) {
      answer.textContent = "This site can’t build new lessons. You can still write and copy a question in the player.";
    } else {
      answer.replaceChildren("To build a lesson, start Unfold on this computer, then ");
      const link = document.createElement("a");
      link.href = "http://127.0.0.1:8820/?ask=new";
      link.textContent = "Open desktop Unfold";
      answer.append(link, ".");
    }
  }
  byId("ufNewQuestion").onclick = () => {
    opening++;
    pause();
    stopClock();
    button.disabled = field.readOnly = false;
    displayedState = null;
    form.hidden = buildState() !== "ready";
    showCount();
    dialog.showModal();
    refreshAvailability();
  };
  form.onsubmit = async event => {
    event.preventDefault();
    const question = field.value.trim();
    if (!question || button.disabled) return;
    const submittedOpening = opening;
    const stillOpen = () => dialog.open && opening === submittedOpening;
    button.disabled = field.readOnly = true;
    answer.textContent = "Building your lesson…";
    const started = Date.now();
    const tick = () => {
      wait.textContent = "This usually takes under a minute. " + Math.round((Date.now() - started) / 1000) + " s so far.";
    };
    tick();
    wait.hidden = false;
    clock = setInterval(() => stillOpen() ? tick() : clearInterval(clock), 1000);
    try {
      const sample = getSample();
      let result;
      if (sample) {
        result = await sample(prompt(question), {cache:false, modelTier:"complex"});
      } else {
        const response = await fetch("/api/unfold-ask", {
          method: "POST", headers: {"Content-Type":"application/json"},
          // The server reads the material from context; question only names it.
          body: JSON.stringify({mode:"lesson", question: question.slice(0, 600), context:prompt(question)})
        }).catch(() => { throw plain("Desktop Unfold is not responding. Check that it is running, then try again."); });
        result = await response.json().catch(() => {
          throw plain("This page cannot build lessons. Start desktop Unfold with Open Unfold.command, then try again.");
        });
        if (!response.ok) throw plain(result.error || "Desktop Unfold could not build the lesson. Try again.");
      }
      if (!stillOpen()) return;
      await openLesson(result.text);
      if (!stillOpen()) return;
      if (field.value.trim() === question) field.value = "";
      answer.textContent = "";
      dialog.close();
      byId("ufTitle").focus();
    } catch (error) {
      if (stillOpen()) answer.textContent = error.plain ? error.message : error.code === "rate_limited" ?
        "Claude is busy right now. Wait a minute, then try again." :
        "That lesson did not come back in a usable shape. Try again, or ask a shorter question.";
    } finally {
      if (stillOpen()) {
        stopClock();
        button.disabled = field.readOnly = false;
      }
    }
  };
  return refreshAvailability;
};

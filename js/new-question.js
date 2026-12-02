window.Unfold.setupNewQuestion = function (getSample, pause, openLesson) {
  const byId = id => document.getElementById(id);
  const dialog = byId("ufNewDialog"), form = byId("ufNewForm");
  const field = byId("ufNewText"), answer = byId("ufNewAnswer");
  const button = form.querySelector("button");
  const desktop = /^(localhost|127(?:\.\d+){3})$/i.test(location.hostname);
  const theme = byId("ufTheme");
  try {
    const saved = localStorage.getItem("unfold.theme");
    if (Array.from(theme.options).some(option => option.value === saved)) theme.value = saved;
  } catch {}
  document.documentElement.dataset.theme = theme.value;
  theme.onchange = () => {
    document.documentElement.dataset.theme = theme.value;
    try { localStorage.setItem("unfold.theme", theme.value); } catch {}
  };
  let pending = false;
  byId("ufNewQuestion").onclick = () => {
    pause();
    dialog.showModal();
    field.focus();
    button.disabled = pending;
    if (!desktop && !getSample()) {
      answer.replaceChildren("Open desktop Unfold to get an answer. ");
      const link = document.createElement("a");
      link.href = "http://127.0.0.1:8820/?ask=new";
      link.textContent = "Open desktop Unfold";
      answer.append(link);
      button.disabled = true;
    }
  };
  form.onsubmit = async event => {
    event.preventDefault();
    const question = field.value.trim();
    if (!question || button.disabled) return;
    pending = true;
    button.disabled = true;
    answer.textContent = "Building your lesson…";
    try {
      const sample = getSample();
      const prompt = window.Unfold.generation.prompt(question);
      let result;
      if (sample) {
        result = await sample(prompt, {cache:false, modelTier:"complex"});
      } else {
        const response = await fetch("/api/unfold-ask", {
          method: "POST", headers: {"Content-Type":"application/json"},
          body: JSON.stringify({mode:"lesson", question, context:prompt})
        });
        result = await response.json();
        if (!response.ok) throw new Error(result.error || "The answer is unavailable.");
      }
      await openLesson(result.text);
      answer.textContent = "";
      dialog.close();
    } catch (error) {
      answer.textContent = error.message || "Could not get an answer. Try again.";
    } finally {
      pending = false;
      button.disabled = false;
    }
  };
  if (new URLSearchParams(location.search).get("ask") === "new") byId("ufNewQuestion").click();
};

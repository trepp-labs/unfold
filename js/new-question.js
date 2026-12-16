window.Unfold.setupNewQuestion = function (getSample, buildState, pause, openLesson) {
  const byId = id => document.getElementById(id);
  const dialog = byId("ufNewDialog"), form = byId("ufNewForm");
  const field = byId("ufNewText"), answer = byId("ufNewAnswer");
  const count = byId("ufNewCount"), wait = byId("ufNewWait");
  const button = form.querySelector("button");
  const webBox = byId("ufNewWeb"), topicField = byId("ufNewTopic");
  const copyPromptBtn = byId("ufCopyPrompt"), copyPromptStatus = byId("ufCopyPromptStatus");
  const promptFallback = byId("ufPromptFallback");
  const importForm = byId("ufNewImportForm"), importField = byId("ufNewImport");
  const importBtn = byId("ufImportPlay"), importStatus = byId("ufImportStatus");
  const studioPreview = byId("ufStudioPreview"), studioIssues = byId("ufStudioIssues");
  const studioBadge = byId("ufStudioBadge"), studioStats = byId("ufStudioStats");
  const studioTitle = byId("ufStudioTitle"), studioWarnings = byId("ufStudioWarnings");
  const studioOutline = byId("ufStudioOutline");
  const studioUploadBtn = byId("ufStudioUpload"), studioFileInput = byId("ufStudioFile");
  const studioSampleMd = byId("ufStudioSampleMd"), studioSampleJson = byId("ufStudioSampleJson");
  const studio = window.Unfold.studio;
  const el = window.Unfold.util.el;
  const theme = byId("ufTheme");
  const loopback = /^(localhost|127(?:\.\d+){3}|\[::1\]|::1)$/i.test(location.hostname);
  // Desktop Unfold takes up to 14,000 characters of prompt; the rest of it is the lesson format.
  const prompt = window.Unfold.generation.prompt;
  field.maxLength = 14000 - prompt("").length;
  if (topicField) topicField.maxLength = 14000 - prompt("", {webImport: true}).length;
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
    const ready = state === "ready";
    const checking = state === "checking";
    form.hidden = !ready;
    if (webBox) webBox.hidden = ready || checking;
    answer.textContent = "";
    if (ready) {
      field.focus();
    } else if (checking) {
      answer.textContent = "Checking whether this computer can build a lesson…";
    } else {
      if (topicField) topicField.focus();
      if (state === "local-unavailable") {
        answer.textContent = "Live generation needs Claude Code on this Mac. Use the 2-step prompt & import flow above instead.";
      } else if (!loopback) {
        answer.textContent = "Copy the prompt for Claude or ChatGPT, then paste the returned JSON to play and share it here.";
      } else {
        answer.replaceChildren("Use the 2-step flow above, or start Unfold on this computer and ");
        const link = document.createElement("a");
        link.href = "http://127.0.0.1:8820/?ask=new";
        link.textContent = "Open desktop Unfold";
        answer.append(link, ".");
      }
    }
  }
  if (copyPromptBtn) {
    copyPromptBtn.onclick = async () => {
      const topic = topicField.value.trim();
      if (!topic) {
        copyPromptStatus.textContent = "Type a topic or question first.";
        topicField.focus();
        return;
      }
      const fullPrompt = prompt(topic, {webImport: true});
      promptFallback.hidden = true;
      try {
        await navigator.clipboard.writeText(fullPrompt);
        copyPromptStatus.textContent = "Prompt copied. Paste it into Claude or ChatGPT, then paste the JSON below.";
      } catch {
        promptFallback.value = fullPrompt;
        promptFallback.hidden = false;
        promptFallback.focus();
        promptFallback.select();
        copyPromptStatus.textContent = "Clipboard unavailable. Copy the prompt from the box below.";
      }
    };
  }
  function renderStudioAnalysis(analysis) {
    if (!studioPreview || !studioIssues) return;
    if (!analysis || analysis.mode === "empty") {
      studioPreview.hidden = true;
      studioIssues.hidden = true;
      studioIssues.textContent = "";
      if (importField) importField.setAttribute("aria-invalid", "false");
      return;
    }
    if (!analysis.ok) {
      studioPreview.hidden = true;
      studioIssues.replaceChildren(...analysis.issues.map(msg => el("p", null, msg)));
      studioIssues.hidden = false;
      if (importField) importField.setAttribute("aria-invalid", "true");
      return;
    }
    studioIssues.hidden = true;
    studioIssues.textContent = "";
    if (importField) importField.setAttribute("aria-invalid", "false");
    const s = analysis.summary;
    const badgeLabel = analysis.mode === "markdown"
      ? "Markdown → Lesson"
      : analysis.repaired
        ? "JSON · auto-repaired"
        : "JSON · valid";
    if (studioBadge) {
      studioBadge.textContent = badgeLabel;
      studioBadge.dataset.mode = analysis.mode;
    }
    if (studioStats) {
      const chWord = s.chapterCount === 1 ? "chapter" : "chapters";
      const layoutLabel = s.layout === "code" ? "Code + Board" : "Board";
      studioStats.textContent = `${s.kind} · ${s.chapterCount} ${chWord} · ${s.beatCount} beats · ${layoutLabel}`;
    }
    if (studioTitle) studioTitle.textContent = s.title;
    if (studioWarnings) {
      if (analysis.warnings.length) {
        studioWarnings.replaceChildren(...analysis.warnings.map(w => el("li", null, w)));
        studioWarnings.hidden = false;
      } else {
        studioWarnings.textContent = "";
        studioWarnings.hidden = true;
      }
    }
    if (studioOutline) {
      studioOutline.replaceChildren(...s.outline.map(item => {
        const li = el("li");
        if (item.chapter) li.append(el("span", "uf-studio-chap", item.chapter), " ");
        li.append(el("span", "uf-studio-say", item.say));
        return li;
      }));
    }
    studioPreview.hidden = false;
  }

  function updateStudioPreview() {
    if (!studio || !importField) return null;
    const analysis = studio.inspectInput(importField.value);
    renderStudioAnalysis(analysis);
    return analysis;
  }

  function setImportStatus(msg) {
    if (!importStatus) return;
    importStatus.textContent = msg || "";
    const duplicated = !!(msg && studioIssues && !studioIssues.hidden && studioIssues.textContent.trim() === msg.trim());
    importStatus.classList.toggle("uf-sr", duplicated);
  }
  if (importField) {
    importField.addEventListener("input", () => {
      setImportStatus("");
      updateStudioPreview();
    });
  }
  if (studioUploadBtn && studioFileInput) {
    studioUploadBtn.onclick = () => studioFileInput.click();
    studioFileInput.onchange = async () => {
      const file = studioFileInput.files?.[0];
      studioFileInput.value = "";
      if (!file) return;
      if (studio && file.size > studio.IMPORT_LIMIT) {
        setImportStatus("That file is too large to import (limit is 128 KB).");
        return;
      }
      try {
        importField.value = await file.text();
        updateStudioPreview();
        setImportStatus(`Loaded ${file.name}. Review the preview below, then click Import & play.`);
        importField.focus();
      } catch {
        setImportStatus("Could not read that file. Try pasting its contents instead.");
      }
    };
  }
  if (studioSampleMd && studio) {
    studioSampleMd.onclick = () => {
      importField.value = studio.SAMPLES.markdown;
      updateStudioPreview();
      setImportStatus("Loaded Markdown sample. Click Import & play to watch it unfold.");
      importBtn?.focus();
    };
  }
  if (studioSampleJson && studio) {
    studioSampleJson.onclick = () => {
      importField.value = studio.SAMPLES.json;
      updateStudioPreview();
      setImportStatus("Loaded JSON sample. Click Import & play to watch it unfold.");
      importBtn?.focus();
    };
  }

  if (importForm) {
    const IMPORT_LIMIT = studio?.IMPORT_LIMIT || 128 * 1024;
    importForm.onsubmit = async event => {
      event.preventDefault();
      const raw = importField.value.trim();
      if (!raw) {
        setImportStatus("Paste lesson JSON or Markdown notes first.");
        importField.focus();
        return;
      }
      if (raw.length > IMPORT_LIMIT) {
        const msg = "That lesson is too large to import (limit is 128 KB).";
        if (studio) renderStudioAnalysis(studio.inspectInput(raw));
        setImportStatus(msg);
        importField.focus();
        return;
      }
      const analysis = studio ? studio.inspectInput(raw) : null;
      if (analysis) {
        renderStudioAnalysis(analysis);
        if (!analysis.ok) {
          setImportStatus(analysis.issues[0] || "Could not read that lesson input.");
          importField.focus();
          return;
        }
      }
      const submittedOpening = opening;
      const stillOpen = () => dialog.open && opening === submittedOpening;
      importBtn.disabled = true;
      setImportStatus("");
      try {
        await openLesson(analysis ? analysis.lesson : raw, {imported: true});
        if (!stillOpen()) return;
        importField.value = "";
        renderStudioAnalysis(null);
        setImportStatus("");
        dialog.close();
        byId("ufTitle").focus();
      } catch (error) {
        if (stillOpen()) setImportStatus(error?.message === "too short" ?
          "That lesson needs at least 3 beats. Paste the full JSON object." :
          error?.message === "Generated lesson has no board content or code." ?
          "That lesson has no board content or code to display. Paste the full JSON object." :
          "Could not read that lesson JSON. Paste the full JSON object returned by Claude or ChatGPT.");
      } finally {
        if (stillOpen()) importBtn.disabled = false;
      }
    };
  }
  byId("ufNewQuestion").onclick = () => {
    opening++;
    pause();
    stopClock();
    button.disabled = field.readOnly = false;
    if (copyPromptStatus) copyPromptStatus.textContent = "";
    if (promptFallback) promptFallback.hidden = true;
    setImportStatus("");
    if (importBtn) importBtn.disabled = false;
    updateStudioPreview();
    displayedState = null;
    const state = buildState();
    form.hidden = state !== "ready";
    if (webBox) webBox.hidden = state === "ready" || state === "checking";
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
      await openLesson(result.text, {allowRun: true});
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

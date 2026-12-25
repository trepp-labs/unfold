<p align="center">
  <img src=".github/readme/card.png" alt="Unfold: explainers that build in front of you" width="100%">
</p>

<p align="center">
  <a href="https://trepp-labs.github.io/unfold/"><b>▶ Try the live demo</b></a>
  &nbsp;·&nbsp; No install, no sign-up, runs in your browser
</p>

**Unfold turns an explanation into something you can play.** Each lesson builds step by step in front of you, with narration, live code you can edit and run, and diagrams that draw themselves. Pause anywhere, change what's on screen, and ask about the step you're on.

<p align="center">
  <img src=".github/readme/player.png" alt="The Unfold player showing the 'Why the cart total crashes' lesson" width="90%">
</p>

<p align="center">
  <img src=".github/readme/solar.png" alt="The clickable cutaway of a Sun-like star in the From fusion to sunlight lesson" width="90%">
</p>

<p align="center">
  <a href="https://trepp-labs.github.io/unfold/?lesson=6&step=2"><b>▶ Open the clickable star cutaway</b></a>
</p>

## What you can do

- **Watch it build.** Narrated steps that write code, equations and diagrams as you go.
- **Touch everything.** Every code step is a sandbox: edit it, press Run, and see the console.
- **Explore and predict.** Click through cutaway diagrams, make a prediction before the answer, and check what you remember.
- **Pick up where you left off.** Unfold remembers your place in each lesson.
- **Ask about the step you're on.** Write a question on any step. It's saved in your browser.
- **Pick a look.** Three themes: Original, Oxblood steel and Blueprint.
- **Share a lesson.** A link or a QR code opens the same lesson on another device.
- **Walk through a diff.** Paste any `git diff` to step through it file by file, with narration.
- **Export to HTML.** Save the open lesson as one file that plays offline.

## Try the six demo lessons

| Lesson | Subject |
| --- | --- |
| Why the cart total crashes | Tracking down a one-character JavaScript bug |
| Solve a quadratic by factoring | Algebra, worked line by line |
| A vinaigrette that holds | A dressing that doesn't split, step by step |
| Who is telling *Frankenstein*? | The novel's three nested narrators |
| How does a star shine? | Fusion in the core, with a prediction to make first |
| From fusion to sunlight | A clickable cutaway of a Sun-like star |

## Run it locally

It's a static site with no build step:

```sh
git clone https://github.com/trepp-labs/unfold
cd unfold
python3 -m http.server 8000
# open http://localhost:8000
```

Turning brand-new questions into full lessons needs desktop Unfold running on the same machine. The public site plays and shares lessons.

### Start a fix from a diff

Run `node serve.mjs` with Node 22 or newer and open `http://127.0.0.1:8000`. Paste a diff, expand **Risk & Failure Checks**, then choose **Start Fix in Trepp Studio**. This starts work in your local Studio on port 7700. The brief includes up to eight prioritized signals, file paths and failure checks. It omits patch lines and withholds paths that look like credentials.

With a plain static server on localhost or 127.0.0.1, the button copies a curl command to run in Terminal. You can also open Studio and paste the brief if the idea field is empty. Hosted pages and offline decks offer **Copy Trepp Studio Brief**.

## Built with

Plain HTML, CSS and JavaScript, with [CodeMirror](https://codemirror.net/) for the editor, [KaTeX](https://katex.org/) for maths, and a QR code library for sharing. Their licenses are in [`vendor-licenses/`](vendor-licenses/).

---

<sub>Made at <a href="https://github.com/trepp-labs">Trepp Labs</a> by <a href="https://github.com/warren-trepp">Warren Trepp</a>.</sub>

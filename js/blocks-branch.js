/* Branching flow. Each source lists its direct choices, including loops and shared destinations. */
(function () {
  const U = window.Unfold;
  if (!U || !U.blocks || !U.util) return;
  const {el, str} = U.util;
  const items = (value, limit) => Array.isArray(value) ? value.slice(0, limit) : [];
  const shortText = (value, limit) => typeof value === "string" ? str(value, limit).trim() : "";
  const nodeId = value => typeof value === "string" && /^[\w-]{1,40}$/.test(value) ? value : "";

  function cleanBranch(raw) {
    if (!raw || typeof raw !== "object") return null;
    const nodes = [];
    const ids = new Set();
    for (const node of items(raw.nodes, 8)) {
      const id = nodeId(node?.id), label = shortText(node?.label, 120);
      if (!id || !label || ids.has(id)) continue;
      nodes.push({id, label});
      ids.add(id);
    }
    const edges = [];
    for (const edge of items(raw.edges, 12)) {
      const from = nodeId(edge?.from), to = nodeId(edge?.to);
      if (!ids.has(from) || !ids.has(to)) continue;
      const label = shortText(edge?.label, 64);
      edges.push(label ? {from, to, label} : {from, to});
    }
    if (nodes.length < 2 || !edges.length) return null;
    const hot = nodeId(raw.hot);
    return ids.has(hot) ? {nodes, edges, hot} : {nodes, edges};
  }

  function paintHot(root, hot) {
    for (const node of root.querySelectorAll("[data-branch-node]")) {
      const current = node.dataset.branchNode === hot;
      node.classList.toggle("uf-hot", current);
      if (current) node.setAttribute("aria-current", "step");
      else node.removeAttribute("aria-current");
    }
  }

  function renderNode(node, className) {
    const item = el("span", "uf-branch-node " + className, node.label);
    item.dataset.branchNode = node.id;
    return item;
  }

  function render(block) {
    const root = el("ul", "uf-branch");
    root.setAttribute("role", "list");
    root.setAttribute("aria-label", "Branching flow");
    const b = cleanBranch(block);
    if (!b) return root;
    const nodes = new Map(b.nodes.map(node => [node.id, node]));
    const destinations = new Set(b.edges.map(edge => edge.to));
    for (const node of b.nodes) {
      const outgoing = b.edges.filter(edge => edge.from === node.id);
      if (!outgoing.length && destinations.has(node.id)) continue;
      const group = el("li", "uf-branch-group uf-card");
      group.appendChild(renderNode(node, "uf-branch-source"));
      if (outgoing.length) {
        const paths = el("ul", "uf-branch-paths");
        paths.setAttribute("role", "list");
        paths.setAttribute("aria-label", "Paths from " + node.label);
        for (const edge of outgoing) {
          const path = el("li", "uf-branch-path");
          const label = el("span", "uf-branch-condition", edge.label || "Then");
          const arrow = el("span", "uf-branch-arrow", "→");
          arrow.setAttribute("aria-hidden", "true");
          path.append(label, arrow, renderNode(nodes.get(edge.to), "uf-branch-target"));
          paths.appendChild(path);
        }
        group.appendChild(paths);
      }
      root.appendChild(group);
    }
    paintHot(root, b.hot);
    return root;
  }

  U.blocks.register("branch", {
    render,
    update(root, prev, next) {
      const a = cleanBranch(prev), b = cleanBranch(next);
      if (!a || !b || JSON.stringify(a.nodes) !== JSON.stringify(b.nodes) || JSON.stringify(a.edges) !== JSON.stringify(b.edges)) return null;
      paintHot(root, b.hot);
      return root;
    },
    sanitize: cleanBranch,
    doc: '{"type":"branch","nodes":[{"id":"check","label":"Log in"},{"id":"allow","label":"Open account"},{"id":"deny","label":"Retry login"}],"edges":[{"from":"check","to":"allow","label":"Valid"},{"from":"check","to":"deny","label":"Invalid"}],"hot":"deny"}  Decision paths with 2 to 8 nodes, up to 12 directed edges; use short unique node ids, explicit edge conditions and optional hot node id; use flow for a straight sequence'
  });
})();

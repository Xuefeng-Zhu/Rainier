import { createElement as h } from "https://esm.sh/react@19.2.9?target=es2022";
import { createRoot } from "https://esm.sh/react-dom@19.2.9/client?target=es2022&deps=react@19.2.9";
import { createLibrary, createParser, defineComponent, Renderer } from "https://esm.sh/@openuidev/react-lang@1.3.0?target=es2022&deps=react@19.2.9,react-dom@19.2.9,zod@4.1.12,@openuidev/lang-core@1.3.0";
import { z } from "https://esm.sh/zod@4.1.12/v4?target=es2022";

const badgeTones = { Clear: "ok", Advisory: "warn", Disrupted: "cancel" };

function briefLibrary(citations) {
  // Match the names and positional arguments in api/brief_ui.py.
  const define = (name, schema, component) => defineComponent({
    name, props: z.object(schema), description: name, component,
  });
  const Header = define("Header", { title: z.string() }, ({ props }) => h("h3", null, props.title));
  const Text = define("Text", { text: z.string() }, ({ props }) => h("p", null, props.text));
  const List = define("List", { items: z.array(z.string()) }, ({ props }) =>
    h("ul", { className: "advice" }, props.items.map((item, index) => h("li", { key: index }, item))));
  const Badge = define("Badge", { label: z.enum(Object.keys(badgeTones)) }, ({ props }) =>
    h("span", { className: "badge tone-" + badgeTones[props.label] },
      props.label === "Advisory" ? "Watch" : props.label));
  const Link = define("Link", { label: z.string(), url: z.string() }, ({ props }) => {
    const href = citations.get(props.url);
    return href
      ? h("a", { href, target: "_blank", rel: "noopener noreferrer" }, props.label)
      : null;
  });
  const Callout = define("Callout", { title: z.string(), text: z.string() }, ({ props }) =>
    h("div", { className: "generated-callout" }, h("strong", null, props.title), h("p", null, props.text)));
  const children = [Header, Text, List, Badge, Link, Callout];
  const Card = define("Card", { children: z.array(z.union(children.map((child) => child.ref))) },
    ({ props, renderNode }) => h("div", { className: "generated-card" }, renderNode(props.children)));
  return createLibrary({ root: "Card", components: [Card, ...children] });
}

async function* briefEvents(result, signal) {
  const response = await fetch("/api/brief-ui", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(result),
    signal,
  });
  if (!response.ok || !response.body || !response.headers.get("content-type")?.startsWith("text/event-stream")) {
    throw new Error("Brief stream is unavailable", { cause: response });
  }

  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let pending = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) throw new Error("Brief stream ended early");
      pending += value;
      const events = pending.split("\n\n");
      pending = events.pop();
      for (const event of events) {
        if (!event.startsWith("data: ")) throw new Error("Invalid brief event");
        const data = JSON.parse(event.slice(6));
        if (data.done === true) return;
        if (typeof data.text !== "string") throw new Error("Invalid brief text");
        yield data.text;
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export async function renderBriefUI(container, result, citations, signal, onFailure) {
  signal.throwIfAborted();
  const library = briefLibrary(citations);
  const fail = () => queueMicrotask(onFailure);
  const root = createRoot(container, { onCaughtError: fail, onUncaughtError: fail });
  signal.addEventListener("abort", () => root.unmount(), { once: true });

  let response = "";
  function render(isStreaming) {
    root.render(h(Renderer, {
      response, library, isStreaming,
      onError: (errors) => {
        if (!isStreaming && errors.length) fail();
      },
    }));
  }

  for await (const text of briefEvents(result, signal)) {
    signal.throwIfAborted();
    response += text;
    render(true);
  }
  signal.throwIfAborted();
  const { root: card, meta } = createParser(library.toJSONSchema(), library.root).parse(response);
  if (card?.typeName !== "Card" || !card.props.children?.length ||
      meta.incomplete || meta.unresolved.length || meta.errors.length) {
    throw new Error("Invalid OpenUI brief");
  }
  render(false);
}

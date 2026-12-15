export function attach(form, endpoint, send = fetch, timer = globalThis) {
  const configured = /^https:\/\/[a-z0-9-]+\.[a-z0-9-]+\.workers\.dev\/feedback$/.test(endpoint);
  const field = form.querySelector("textarea");
  const trap = form.querySelector("input");
  const button = form.querySelector("button");
  const status = form.querySelector("[role=status]");
  const full = "Messages can be up to 10000 characters.";
  const failed = "Your message was not sent. Try again in a few seconds.";
  let busy = false;
  let cooling = false;

  function refresh() {
    button.disabled = busy || cooling || !field.value.trim() || field.value.length > 10000;
  }

  function edit() {
    status.textContent = field.value.length >= 10000 ? full : "";
    refresh();
  }

  field.addEventListener("input", edit);
  form.addEventListener("submit", async event => {
    event.preventDefault();
    refresh();
    if (button.disabled) return;
    const draft = field.value;
    const website = trap.value;
    const controller = new AbortController();
    busy = true;
    field.readOnly = true;
    status.textContent = "";
    refresh();
    let timeout;
    try {
      if (!configured)
        throw Error("Unconfigured");
      const expired = new Promise((_, reject) => {
        timeout = timer.setTimeout(() => {
          reject(Error("Timeout"));
          controller.abort();
        }, 10000);
      });
      const delivery = send(endpoint, {
        method: "POST", credentials: "omit", cache: "no-store", redirect: "error",
        referrerPolicy: "no-referrer", signal: controller.signal,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: draft.replace(/[\uD800-\uDFFF]/gu, "\uFFFD"), website }),
      }).then(response => response.status === 200 ? response.text() : "");
      const receipt = await Promise.race([delivery, expired]);
      if (receipt !== "stored" && !(website && receipt === "ignored")) throw Error("Unconfirmed");
      field.value = "";
      status.textContent = "Your message was sent.";
      cooling = true;
      timer.setTimeout(() => { cooling = false; refresh(); }, 10000);
    } catch {
      status.textContent = failed;
    } finally {
      timer.clearTimeout(timeout);
      field.readOnly = false;
      busy = false;
      refresh();
    }
  });
  edit();
  form.closest("li").hidden = !configured;
}

// Leave blank in the review artifact. Only Alan configures a deployed address.
const endpoint = "https://handwriting-feedback.trace-worker.workers.dev/feedback";
if (typeof document !== "undefined") {
  const form = document.querySelector("#feedback-form");
  if (form) attach(form, endpoint);
}

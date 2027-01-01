/* Apple Maps address-only autocomplete. The domain-restricted browser token is
 * served by the existing portal API. No token, location permission or key is
 * required to type and save an address manually. */
(() => {
  "use strict";
  const states = new WeakMap();
  const forms = new Set(["application-submit", "customer-profile", "contact", "business", "request", "import-existing", "job"]);
  const selector = 'input[name="address"]:not([type="hidden"]), textarea[name="address"], input[name="title"]';
  let searchPromise;
  let sequence = 0;

  function searchService() {
    if (!searchPromise) searchPromise = (async () => {
      const response = await fetch("/dwellingsbydesign/portal-api/bot-config", {
        method: "POST", credentials: "same-origin", cache: "no-store",
        headers: {"Content-Type": "application/json", "X-DD-Portal": "1"}, body: "{}"
      });
      if (!response.ok) throw new Error("Address suggestions unavailable");
      const {mapsToken} = await response.json();
      if (!mapsToken) return null;
      await new Promise((resolve, reject) => {
        const script = document.createElement("script");
        const timer = setTimeout(() => finish(new Error("Apple Maps did not respond")), 12000);
        function finish(error) {
          clearTimeout(timer);
          delete window.ddMapKitReady;
          if (error) { script.remove(); reject(error); }
          else resolve();
        }
        window.ddMapKitReady = () => finish();
        script.src = "https://cdn.apple-mapkit.com/mk/6/mapkit.core.js";
        script.crossOrigin = "anonymous";
        script.async = true;
        script.dataset.callback = "ddMapKitReady";
        script.dataset.libraries = "services";
        script.dataset.token = mapsToken;
        script.addEventListener("error", () => finish(new Error("Apple Maps unavailable")), {once:true});
        document.head.append(script);
      });
      const kit = window.mapkit;
      return new kit.Search({includeAddresses:true, includePointsOfInterest:false,
        includePhysicalFeatures:false, coordinate:new kit.Coordinate(42.9634,-85.6681)});
    })().catch(error => { searchPromise = undefined; throw error; });
    return searchPromise;
  }
  function eligible(input) {
    return input?.matches?.(selector) && forms.has(input.form?.dataset.form) &&
      (input.name !== "title" || input.form.dataset.form === "job");
  }
  function stateFor(input) {
    let s = states.get(input);
    if (s) return s;
    const container = document.createElement("div");
    container.className = "address-autocomplete";
    const status = document.createElement("div");
    status.className = "address-match-status";
    status.setAttribute("role", "status");
    const list = document.createElement("div");
    list.className = "address-suggestions";
    list.id = "address-suggestions-" + (++sequence);
    list.setAttribute("aria-label", "Apple Maps address suggestions");
    list.hidden = true;
    container.append(status, list);
    // Keep buttons outside the field label so tapping a suggestion does not
    // trigger the label's default activation of the input.
    input.closest("label").after(container);
    input.setAttribute("autocomplete", "off");
    input.setAttribute("aria-controls", list.id);
    s = {container, status, list, generation:0, match:null, timer:null, controller:null};
    states.set(input, s);
    list.addEventListener("focusout", event => {
      if (!container.contains(event.relatedTarget) && event.relatedTarget !== input) cancel(s);
    });
    list.addEventListener("keydown", event => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        cancel(s);
        input.focus();
      } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const next = event.key === "ArrowDown" ? event.target.nextElementSibling : event.target.previousElementSibling;
        if (next) next.focus();
        else if (event.key === "ArrowUp") input.focus();
      }
    });
    return s;
  }
  function cancel(s) {
    clearTimeout(s.timer);
    s.controller?.abort();
    s.generation++;
    s.list.replaceChildren();
    s.list.hidden = true;
  }
  function active(input, s, generation) {
    return input.isConnected && s.generation === generation;
  }
  function formatPlace(place) {
    const number = place.subThoroughfare;
    const street = place.thoroughfare;
    const city = place.locality;
    const state = place.administrativeAreaCode || place.administrativeArea;
    const zip = place.postCode;
    const latitude = place.coordinate?.latitude, longitude = place.coordinate?.longitude;
    if (![number,street,city,state,zip].every(x => typeof x === "string" && x.trim())
      || !Number.isFinite(latitude) || !Number.isFinite(longitude)
      || Math.abs(latitude)>90 || Math.abs(longitude)>180) return null;
    return {address: [number+" "+street, city+", "+state+" "+zip].join(", "), latitude, longitude};
  }
  async function choose(input, s, search, result) {
    cancel(s);
    const generation = s.generation;
    const original = input.value;
    s.status.textContent = "Checking address…";
    s.controller = new AbortController();
    try {
      const response = await search.search(result, {signal:s.controller.signal});
      if (!active(input,s,generation) || input.value !== original) return;
      const match = response.places?.map(formatPlace).find(Boolean);
      if (!match) { s.status.textContent = "Choose a complete street address, including house number and ZIP."; return; }
      // Input remains editable: any later edit invalidates the match.
      const unit = original.match(/(?:^|\s)(?:apt\.?|apartment|unit|ste\.?|suite|#)\s*#?\s*[\w-]+(?=,|$)/i)?.[0].trim();
      if (unit) match.address = match.address.replace(",", ", " + unit + ",");
      input.value = match.address;
      s.match = {...match, value: input.value};
      s.status.textContent = "✓ Matched in Apple Maps";
      input.focus();
    } catch (error) {
      if (active(input,s,generation)) s.status.textContent = "Could not match address. You can enter it manually.";
    }
  }
  function schedule(input) {
    const s = stateFor(input);
    cancel(s);
    s.match = null;
    s.status.textContent = "";
    const query = input.value.trim();
    if (query.length < 3) return;
    const generation = s.generation;
    s.timer = setTimeout(async () => {
      try {
        const search = await searchService();
        if (!active(input,s,generation) || document.activeElement !== input) return;
        if (!search) return; // optional feature not configured
        s.controller = new AbortController();
        s.status.textContent = "Searching Apple Maps…";
        const response = await search.autocomplete(query, {signal:s.controller.signal});
        if (!active(input,s,generation) || document.activeElement !== input) return;
        const results = (response.results || []).slice(0,5);
        s.status.textContent = results.length ? "Select an address to match it in Apple Maps." : "No matches. You can enter the address manually.";
        for (const result of results) {
          const button = document.createElement("button");
          button.type = "button";
          button.textContent = (result.displayLines || []).join(", ");
          if (!button.textContent) continue;
          button.addEventListener("click", () => choose(input,s,search,result));
          s.list.append(button);
        }
        s.list.hidden = !s.list.childElementCount;
      } catch (error) {
        if (active(input,s,generation)) s.status.textContent = "Address suggestions unavailable. You can enter the address manually.";
      }
    }, 350);
  }
  document.addEventListener("input", event => {
    if (eligible(event.target)) schedule(event.target);
  });
  document.addEventListener("focusin", event => {
    if (!eligible(event.target)) return;
    const input = event.target;
    const s = stateFor(input);
    if (input.value.trim() && !s.match && !s.list.childElementCount) schedule(input);
  });
  document.addEventListener("focusout", event => {
    if (!eligible(event.target)) return;
    const s = states.get(event.target);
    if (s && !s.container.contains(event.relatedTarget)) {
      // Let pending selection finish, but hide the suggestion list on blur.
      if (!s.list.hidden) cancel(s);
    }
  });
  document.addEventListener("keydown", event => {
    if (!eligible(event.target)) return;
    const s = states.get(event.target);
    if (!s || s.list.hidden) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      s.list.querySelector("button")?.focus();
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopImmediatePropagation();
      cancel(s);
    }
  }, true);
  window.DDAddress = {
    match(form, name) {
      const input = form.elements.namedItem(name);
      const match = states.get(input)?.match;
      if (!match || input.value !== match.value) return null;
      return {address: match.address, latitude: match.latitude, longitude: match.longitude};
    }
  };
})();

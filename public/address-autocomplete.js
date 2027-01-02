/* Apple Maps address-only autocomplete. The domain-restricted browser token is
 * served by the existing portal API. No token, location permission or key is
 * required to type and save an address manually. */
(() => {
  "use strict";
  const states = new WeakMap();
  const forms = new Set(["application-submit", "customer-profile", "contact", "business", "request", "import-existing", "job"]);
  const selector = 'input[name="address"]:not([type="hidden"]), textarea[name="address"], input[name="billingAddress"], input[name="title"]';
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
      (input.name !== "title" || input.form.dataset.form === "job") &&
      (input.name !== "billingAddress" || input.form.dataset.form === "application-submit");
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
    s = {container, status, list, generation:0, selected:null, match:null, timer:null, controller:null};
    states.set(input, s);
    list.addEventListener("focusout", event => {
      if (!list.hidden && !container.contains(event.relatedTarget) && event.relatedTarget !== input) cancel(s);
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
    s.controller = null;
    s.generation++;
    s.list.hidden = true;
    s.list.replaceChildren();
  }
  function active(input, s, generation) {
    return input.isConnected && s.generation === generation;
  }
  function cleanAddress(value) {
    return String(value || "").trim()
      .replace(/(?:,\s*|\n)(?:United States(?: of America)?|USA|US|Canada)\s*$/i, "")
      .replace(/\s*\n\s*/g, ", ").replace(/,\s*/g, ", ");
  }
  function addressText(place) {
    const street = place.fullThoroughfare || [place.subThoroughfare, place.thoroughfare].filter(Boolean).join(" ");
    const city = place.locality;
    const state = place.administrativeAreaCode || place.administrativeArea;
    const zip = place.postCode;
    if (street && /^\d/.test(street) && city && state) {
      return [street, city, [state, zip].filter(Boolean).join(" ")].join(", ");
    }
    return cleanAddress(place.formattedAddress || (place.displayLines || []).join(", "));
  }
  function addressKey(address) {
    // Only accept an enriched result for the chosen street and locality.
    // Ignore ZIP and common street-suffix spelling differences.
    return cleanAddress(address).toLowerCase()
      .replace(/\b\d{5}(?:-\d{4})?\s*$/, "")
      .replace(/\b(street|avenue|road|drive|lane|court|boulevard|place|circle|trail)\b/g,
        suffix => ({street:"st",avenue:"ave",road:"rd",drive:"dr",lane:"ln",court:"ct",boulevard:"blvd",place:"pl",circle:"cir",trail:"trl"})[suffix])
      .replace(/[^a-z0-9]/g, "");
  }
  function hasZip(address) {
    return /\b\d{5}(?:-\d{4})?\s*$/.test(address);
  }
  function matchFor(place, address) {
    const latitude = place.coordinate?.latitude, longitude = place.coordinate?.longitude;
    // A city, street-only, or other approximate result must not create a pin.
    if (!/^\d[^,]+,\s*[^,]+,\s*[^,]+/.test(address)
      || !Number.isFinite(latitude) || !Number.isFinite(longitude)
      || Math.abs(latitude)>90 || Math.abs(longitude)>180) return null;
    return {address, latitude, longitude};
  }
  function withUnit(address, original) {
    const unit = original.match(/(?:^|\s)(?:apt\.?|apartment|unit|ste\.?|suite|#)\s*#?\s*[\w-]+(?=,|$)/i)?.[0].trim();
    return unit && !address.toLowerCase().includes(unit.toLowerCase()) ?
      address.replace(",", ", " + unit + ",") : address;
  }
  async function choose(input, s, search, result) {
    const original = input.value;
    const selected = addressText(result);
    if (!selected) return;
    cancel(s);
    const generation = s.generation;
    // The selected autocomplete response is already valid address text. Never
    // make filling the field dependent on a separate Apple search succeeding.
    function apply(place, address) {
      input.value = withUnit(address, original);
      s.selected = input.value;
      const match = matchFor(place, address);
      s.match = match ? {...match, address:input.value, value:input.value} : null;
    }
    apply(result, selected);
    const current = () => active(input,s,generation) && input.value === s.selected;
    if (s.match && hasZip(selected)) {
      s.status.textContent = "✓ Matched in Apple Maps";
      return;
    }
    s.status.textContent = "Address selected. Looking up ZIP code and map pin…";
    const controller = new AbortController();
    s.controller = controller;
    // MapKit supports both the completion and a plain address string. Retry
    // the text when the completion lookup is rejected or returns no exact match.
    for (const query of [result, selected]) {
      if (!current()) return;
      try {
        const response = await search.search(query, {signal:controller.signal});
        if (!current()) return;
        const candidates = (response?.places || []).map(place => ({place, address:addressText(place)}))
          .filter(({place,address}) => address && (addressKey(address) === addressKey(selected) ||
             (result.id && place.id === result.id)));
        const best = candidates.find(({place,address}) => matchFor(place,address) && hasZip(address)) ||
          candidates.find(({place,address}) => matchFor(place,address));
        if (best) {
          // Do not replace an already available ZIP with a less complete result.
          const address = hasZip(selected) && !hasZip(best.address) ? selected : best.address;
          apply(best.place, address);
          if (s.match && hasZip(address)) break;
        }
      } catch {
        if (!current() || controller.signal.aborted) return;
      }
    }
    if (!current()) return;
    s.controller = null;
    s.status.textContent = s.match ?
      (hasZip(input.value) ? "✓ Matched in Apple Maps" : "✓ Matched in Apple Maps. Add ZIP code if needed.") :
      "Address selected. Map pin unavailable; check the ZIP code if needed.";
  }
  function schedule(input) {
    const s = stateFor(input);
    cancel(s);
    s.match = null;
    s.selected = null;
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
        s.controller = null; // the completed autocomplete request no longer needs cancellation
        const results = (response.results || []).slice(0,5);
        s.status.textContent = results.length ? "Select an address to match it in Apple Maps." : "No matches. You can enter the address manually.";
        for (const result of results) {
          const button = document.createElement("button");
          button.type = "button";
          button.textContent = (result.displayLines || []).join(", ");
          if (!button.textContent) continue;
          // Prevent pointer focus from blurring/removing the suggestion before click (Safari).
          button.addEventListener("pointerdown", event => event.preventDefault());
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
    if (input.value.trim() && input.value !== s.selected && !s.list.childElementCount) schedule(input);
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

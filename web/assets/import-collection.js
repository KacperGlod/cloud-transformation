import {element} from "./common.js";

export function createImportCollectionPicker(select) {
  select.addEventListener("change", () => select.setCustomValidity(""));
  return {
    reset() {
      select.value = "";
      select.setCustomValidity("");
    },
    update(collections) {
      const previous = select.value;
      const none = element("option", "", "Bez kolekcji");
      none.value = "";
      const options = collections.map(collection => {
        const option = element("option", "", collection.name);
        option.value = collection.id;
        return option;
      });
      const missing = previous && !collections.some(collection => collection.id === previous);
      if (missing) {
        const unavailable = element("option", "", "Wybrana kolekcja jest niedostępna");
        unavailable.value = previous;
        unavailable.disabled = true;
        options.push(unavailable);
      }
      select.replaceChildren(none, ...options);
      select.value = previous;
      select.setCustomValidity(missing ? "Wybrana kolekcja jest niedostępna. Wybierz inną lub Bez kolekcji." : "");
    },
  };
}

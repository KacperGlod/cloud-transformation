import {api, json, sizeLabel, active, statusLabel, element} from "./common.js";
import {sortClouds} from "./cloud-sorting.js";
import {createJobControls} from "./job-controls.js";
import {createCloudInfoPanel} from "./cloud-info.js";
import {createCollections} from "./collections.js";
import {createLibrarySelection} from "./library-selection.js";
import {createProjectSharing} from "./project-sharing.js";
import {rememberLibraryView, returningViewerCloud} from "./library-navigation.js";
import {createImportCollectionPicker} from "./import-collection.js";
const cloudInfo = createCloudInfoPanel({showPublicLink: true, onCollectionSelect(collection) {
  byId("search").value = "";
  byId("status_filter").value = "all";
  if (!collectionPanel.select(collection.id)) return null;
  const filter = byId("collection_filter");
  filter.scrollIntoView({block: "center"});
  return filter;
}});
const byId = id => document.getElementById(id);
const initialFilters = new URLSearchParams(window.location.search);
const returnCloudId = initialFilters.get("highlight") || returningViewerCloud(document.referrer,
  performance.getEntriesByType("navigation")[0]?.type, window.location.origin);
let returnHighlight = returnCloudId ? {cloudId: returnCloudId, startedAt: null} : null;
if (initialFilters.has("highlight")) {
  const url = new URL(window.location.href);
  url.searchParams.delete("highlight");
  window.history.replaceState(window.history.state, "", url);
}
byId("search").value = initialFilters.get("q") || "";
const initialStatus = initialFilters.get("status");
const statusFilter = byId("status_filter");
statusFilter.value = [...statusFilter.options].some(option => option.value === initialStatus) ? initialStatus : "all";
const sortButtons = document.querySelectorAll(".sort-button");
let sortColumn = "createdAt";
let sortDirection = "descending";
let clouds = [];
let jobs = [];
let projects = [];
let collections = [];
let selected = null;
let timer;
let refreshVersion = 0;
let toastTimer;
let uploading = false;
let changingPassword = false;
const openingResults = new Set();
const unavailableLegacyResults = new Set();
const collectionPanel = createCollections({onFilterChange: render, onChanged: refresh, onError: error => toast(error.message)});
const bulkSelection = createLibrarySelection({onChanged: refresh, onMessage: toast});
const projectSharing = createProjectSharing({onChanged: refresh});
const importCollection = createImportCollectionPicker(byId("upload_collection"));

function toast(message) {
  byId("toast").textContent = message;
  byId("toast").hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { byId("toast").hidden = true; }, 4500);
}

function openUpload() {
  importCollection.update(collections);
  byId("upload_status").textContent = "";
  byId("upload_progress").hidden = true;
  byId("upload_dialog").showModal();
}
byId("add_cloud").addEventListener("click", openUpload);
byId("empty_upload").addEventListener("click", openUpload);
for (const button of document.querySelectorAll("dialog .close")) {
  button.addEventListener("click", () => {
    const dialog = button.closest("dialog");
    if (dialog.id === "password_dialog" ? !changingPassword : !uploading) dialog.close();
  });
}
byId("upload_dialog").addEventListener("cancel", event => { if (uploading) event.preventDefault(); });
byId("password_dialog").addEventListener("cancel", event => { if (changingPassword) event.preventDefault(); });
byId("password_dialog").addEventListener("close", () => {
  byId("password_form").reset();
  byId("password_status").textContent = "";
});
byId("change_password").addEventListener("click", () => byId("password_dialog").showModal());
byId("password_form").addEventListener("submit", async event => {
  event.preventDefault();
  if (changingPassword) return;
  byId("password_status").textContent = "";
  if (byId("new_password").value !== byId("confirm_password").value) {
    byId("password_status").textContent = "Nowe hasła nie są takie same.";
    byId("confirm_password").focus();
    return;
  }
  const credentials = {currentPassword: byId("current_password").value, newPassword: byId("new_password").value};
  changingPassword = true;
  for (const control of byId("password_form").elements) control.disabled = true;
  byId("password_submit").textContent = "Zapisywanie…";
  try {
    await api("/api/auth/password", json("POST", credentials));
    byId("password_dialog").close();
    toast("Hasło zostało zmienione.");
  } catch (error) {
    byId("password_status").textContent = error.message;
  } finally {
    changingPassword = false;
    for (const control of byId("password_form").elements) control.disabled = false;
    byId("password_submit").textContent = "Zapisz hasło";
  }
});

function badge(status) {
  return element("span", `badge ${active(status) ? "active" : status === "completed" ? "ready" : status}`, statusLabel(status));
}

function cloudStatus(cloud) {
  if (!active(cloud.status)) return badge(cloud.status);
  const job = jobs.find(job => job.cloudId === cloud.id && active(job.status));
  const value = job?.status === "uploading" ? job.uploadProgress : job?.progress;
  const waiting = !job || ["queued", "processing", "cancelling"].includes(job.status);
  const percent = !waiting && Number.isFinite(value) && value > 0 ? Math.min(100, Math.round(value)) : null;
  const container = element("div", "cloud-status-progress");
  const label = element("div", "cloud-status-label");
  label.append(badge(cloud.status));
  if (percent !== null) label.append(element("span", "cloud-progress-value", `${percent}%`));
  const progress = element("progress");
  progress.max = 100;
  if (percent !== null) progress.value = percent;
  const phase = statusLabel(job?.status || cloud.status);
  progress.setAttribute("aria-label", `Postęp przetwarzania chmury ${cloud.name}`);
  progress.setAttribute("aria-valuetext", percent === null ? phase : `${phase}: ${percent}%`);
  progress.title = percent === null ? phase : `${phase}: ${percent}%`;
  container.append(label, progress);
  return container;
}

function renderSortHeaders() {
  for (const button of sortButtons) {
    const selected = button.dataset.sort === sortColumn;
    const heading = button.closest("th");
    if (selected) heading.setAttribute("aria-sort", sortDirection);
    else heading.removeAttribute("aria-sort");
    button.querySelector(".sort-indicator").textContent = selected ? (sortDirection === "ascending" ? "↑" : "↓") : "↕";
    const nextDirection = selected && sortDirection === "ascending" ? "malejąco" : "rosnąco";
    button.setAttribute("aria-label", `${button.querySelector(".sort-label").textContent}: sortuj ${nextDirection}`);
  }
}

function highlightReturnedCloud(row) {
  if (!returnHighlight) return;
  if (!row) {
    returnHighlight = null;
    return;
  }
  if (returnHighlight.startedAt === null) {
    returnHighlight.startedAt = performance.now();
    row.scrollIntoView({block: "nearest", inline: "nearest"});
    setTimeout(() => {
      returnHighlight = null;
      const highlighted = byId("cloud_rows").querySelector(".cloud-return-highlight");
      highlighted?.classList.remove("cloud-return-highlight");
      highlighted?.style.removeProperty("animation-delay");
    }, 6000);
  }
  // Polling rebuilds the rows; continue the fade instead of restarting it.
  row.style.animationDelay = `-${performance.now() - returnHighlight.startedAt}ms`;
  row.classList.add("cloud-return-highlight");
}

function render() {
  renderSortHeaders();
  const libraryUrl = new URL(window.location.href);
  const queryValue = byId("search").value;
  const statusValue = byId("status_filter").value;
  if (queryValue) libraryUrl.searchParams.set("q", queryValue);
  else libraryUrl.searchParams.delete("q");
  if (statusValue !== "all") libraryUrl.searchParams.set("status", statusValue);
  else libraryUrl.searchParams.delete("status");
  if (libraryUrl.href !== window.location.href) {
    window.history.replaceState(window.history.state, "", libraryUrl);
  }
  rememberLibraryView();
  byId("total_count").textContent = clouds.length;
  byId("ready_count").textContent = clouds.filter(cloud => cloud.status === "ready").length;
  byId("processing_count").textContent = clouds.filter(cloud => active(cloud.status)).length;
  byId("storage_size").textContent = sizeLabel(clouds.reduce((sum, cloud) => sum + cloud.sizeBytes, 0));
  const query = byId("search").value.toLocaleLowerCase("pl");
  const status = byId("status_filter").value;
  const matching = clouds.filter(cloud => cloud.name.toLocaleLowerCase("pl").includes(query)
    && collectionPanel.includes(cloud.id)
    && (status === "all" || (status === "active" ? active(cloud.status) : cloud.status === status)));
  const visible = sortClouds(matching, sortColumn, sortDirection);
  byId("list_count").textContent = visible.length;
  byId("cloud_rows").replaceChildren();
  let returnedRow = null;
  for (const cloud of visible) {
    const row = element("tr");
    row.dataset.cloudId = cloud.id;
    if (cloud.id === returnHighlight?.cloudId) returnedRow = row;
    const selectionCell = element("td", "cloud-selection-cell");
    selectionCell.append(bulkSelection.checkbox(cloud));
    const nameCell = element("td");
    const title = element("div", "cloud-title");
    const icon = element("span", "cloud-icon", "⠿");
    icon.setAttribute("aria-hidden", "true");
    const description = element("div");
    const name = element("button", "cloud-name-button", cloud.name);
    name.type = "button";
    name.dataset.cloudInfoId = cloud.id;
    name.setAttribute("aria-label", `Informacje o chmurze ${cloud.name}`);
    name.title = "Informacje o chmurze";
    name.addEventListener("click", () => cloudInfo.open(cloud.id, cloud.name, name));
    const nameHeading = element("strong");
    nameHeading.append(name);
    description.append(nameHeading, element("small", "", cloud.format + (cloud.parentCloud ? " · Wynik przetwarzania" : " · Import")));
    title.append(icon, description);
    nameCell.append(title);
    const statusCell = element("td");
    statusCell.append(cloudStatus(cloud));
    if (cloud.error) statusCell.title = cloud.error;
    const visibility = element("td", "visibility", cloud.visibility === "public" ? "◉ Publiczna" : "◈ Prywatna");
    const date = new Date(cloud.createdAt).toLocaleString("pl-PL", {
      day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false,
    });
    const actionsCell = element("td", "cloud-actions-cell");
    const actions = element("div", "row-actions cloud-actions");
    if (cloud.status === "ready") {
      if (cloud.parentCloud) {
        const sourceReady = clouds.some(source => source.id === cloud.parentCloud && source.status === "ready");
        const compare = element(sourceReady ? "a" : "button", "quiet cloud-action-compare", "Porównaj");
        compare.setAttribute("aria-label", `Porównaj chmurę ${cloud.name} z oryginałem`);
        if (sourceReady) {
          compare.href = `/compare?cloud=${encodeURIComponent(cloud.id)}`;
        } else {
          compare.type = "button";
          compare.disabled = true;
          compare.title = "Chmura źródłowa jest niedostępna lub nie jest gotowa";
        }
        actions.append(compare);
      }
      const open = element("a", "cloud-action-open", "Otwórz ↗");
      open.href = cloud.viewerUrl;
      open.setAttribute("aria-label", `Otwórz chmurę ${cloud.name}`);
      actions.append(open);
    }
    const canDownload = cloud.status === "ready" && cloud.sourceAvailable;
    const download = element(canDownload ? "a" : "button", "quiet download", "Pobierz");
    download.setAttribute("aria-label", `Pobierz plik źródłowy chmury ${cloud.name}`);
    if (canDownload) {
      download.href = `/api/clouds/${cloud.id}/download`;
      download.download = cloud.downloadName;
      download.title = `Pobierz ${cloud.downloadName}`;
    } else {
      download.type = "button";
      download.disabled = true;
      download.title = active(cloud.status) ? "Poczekaj na zakończenie przetwarzania" : "Brak pliku źródłowego do pobrania";
    }
    actions.append(download);
    const edit = element("button", "quiet cloud-action-edit", "Edytuj");
    edit.type = "button";
    edit.addEventListener("click", () => {
      selected = cloud;
      byId("edit_name").value = cloud.name;
      byId("edit_visibility").value = cloud.visibility;
      byId("edit_status").textContent = "";
      byId("edit_dialog").showModal();
    });
    const remove = element("button", "quiet cloud-action-remove", "Usuń");
    remove.type = "button";
    remove.disabled = active(cloud.status);
    remove.title = remove.disabled ? "Poczekaj na zakończenie przetwarzania" : `Usuń ${cloud.name}`;
    remove.addEventListener("click", () => {
      selected = cloud;
      byId("delete_name").textContent = cloud.name;
      byId("delete_status").textContent = "";
      byId("delete_dialog").showModal();
    });
    actions.append(edit, remove);
    actionsCell.append(actions);
    row.append(selectionCell, nameCell, statusCell, visibility, element("td", "muted", sizeLabel(cloud.sizeBytes)), element("td", "muted", date), actionsCell);
    byId("cloud_rows").append(row);
  }
  bulkSelection.update({clouds, visible, collections, currentCollection: collectionPanel.currentCollection(),
    scope: JSON.stringify([query, status, byId("collection_filter").value])});
  byId("empty_state").hidden = visible.length > 0;
  byId("empty_title").textContent = clouds.length ? "Brak pasujących chmur" : "Twoja biblioteka jest gotowa";
  byId("empty_description").textContent = clouds.length ? (collectionPanel.isFiltered() ? "Zmień kolekcję, wyszukiwanie lub status." : "Zmień nazwę wyszukiwania lub wybrany status.") : "Dodaj pierwszy plik LAS, LAZ, PLY, PTS lub PTX, aby rozpocząć pracę.";
  byId("empty_upload").hidden = clouds.length > 0;
  byId("load_status").textContent = `${clouds.length} chmur w bibliotece · Statusy aktualizują się automatycznie`;
  renderJobs();
  highlightReturnedCloud(returnedRow);
}

function jobResultUrl(job) {
  if (job.status !== "completed") return null;
  if (Object.hasOwn(job, "resultViewerUrl")) return job.resultViewerUrl;
  // The dashboard can be refreshed while the server still runs older code.
  if (!job.pointCloudUrl || unavailableLegacyResults.has(job.id)) return null;
  return `/viewer?cloud=${encodeURIComponent(job.cloudId)}`;
}

async function legacyResultFilesAvailable(pointCloudUrl) {
  const entry = new URL(pointCloudUrl, location.origin);
  const files = [entry];
  if (entry.pathname.endsWith("/metadata.json")) {
    files.push(new URL("hierarchy.bin", entry), new URL("octree.bin", entry));
  }
  const responses = await Promise.all(files.map(
    url => fetch(url, {method: "HEAD", cache: "no-store"}),
  ));
  if (responses.some(response => [403, 404, 409, 410].includes(response.status)
    || (response.ok && response.headers.get("content-length") === "0"))) return false;
  if (responses.some(response => !response.ok)) {
    throw new Error("Nie udało się sprawdzić plików wyniku. Spróbuj ponownie.");
  }
  return true;
}

function jobResultControls(job) {
  const container = element("span", "job-controls");
  if (!jobResultUrl(job)) {
    container.append(element("span", "muted job-result-unavailable", "Wynik niedostępny"));
    return container;
  }

  const button = element("button", "secondary job-result-open", "Otwórz wynik ↗");
  button.type = "button";
  button.setAttribute("aria-label", `Otwórz wynik: ${job.name}`);
  button.disabled = openingResults.has(job.id);
  button.addEventListener("click", async event => {
    event.preventDefault();
    event.stopPropagation();
    if (openingResults.has(job.id)) return;
    openingResults.add(job.id);
    button.disabled = true;
    try {
      const current = await api(`/api/jobs/${encodeURIComponent(job.id)}`);
      const url = jobResultUrl(current);
      const legacy = !Object.hasOwn(current, "resultViewerUrl");
      if (url && (!legacy || await legacyResultFilesAvailable(current.pointCloudUrl))) {
        window.location.assign(url);
      } else {
        if (legacy) unavailableLegacyResults.add(job.id);
        jobs = jobs.map(item => item.id === current.id ? current : item);
        renderJobs();
        toast("Chmura wynikowa jest już niedostępna.");
      }
    } catch (error) {
      toast(error.message);
    } finally {
      openingResults.delete(job.id);
      const currentButton = byId("job_list").querySelector(
        `details[data-id="${CSS.escape(job.id)}"] .job-result-open`,
      );
      if (currentButton) currentButton.disabled = false;
    }
  });
  container.append(button);
  return container;
}

function renderJobs() {
  const expanded = new Set([...byId("job_list").querySelectorAll("details[open]")].map(node => node.dataset.id));
  byId("job_list").replaceChildren();
  const names = {import: "Import", segmentation: "Segmentacja", transformation: "Transformacja", "point-removal": "Usuwanie punktów"};
  const visibleJobs = [...jobs.filter(job => active(job.status)), ...jobs.filter(job => !active(job.status)).slice(0, 8)];
  for (const job of visibleJobs) {
    const row = element("article", "job job-task");
    const details = element("details", "job-details");
    details.dataset.id = job.id;
    details.open = expanded.has(job.id);
    const summary = element("summary");
    const name = element("strong", "job-name", job.name);
    name.title = job.name;
    summary.append(name);
    if (job.status === "completed") {
      summary.append(jobResultControls(job));
    } else {
      const controls = createJobControls({compact: true, onChange: refresh, onError: error => toast(error.message)});
      controls.update(job);
      summary.append(controls.container);
    }
    if (active(job.status)) {
      const progress = element("progress");
      progress.max = 100;
      if (job.progress > 0) progress.value = job.progress;
      progress.setAttribute("aria-label", `Postęp zadania ${job.name}`);
      summary.append(progress);
    }
    summary.append(element("span", "muted job-kind", names[job.kind]), badge(job.status));
    details.append(summary);
    if (job.error) details.append(element("p", "error", job.error));
    if (job.retryUnavailableReason) details.append(element("p", "job-action-hint", job.retryUnavailableReason));
    details.append(element("pre", "", job.log || "Zadanie oczekuje na rozpoczęcie."));
    row.append(details);
    byId("job_list").append(row);
  }
  if (!jobs.length) byId("job_list").append(element("p", "muted", "Tutaj zobaczysz przebieg importu i przetwarzania chmur."));
}

function renderProjects() {
  const container = byId("saved_project_list");
  container.replaceChildren();
  if (!projects.length) container.append(element("p", "muted", "Zapisz pierwszy projekt w panelu chmur we viewerze."));
  for (const project of projects) {
    const row = element("article", "job saved-project");
    const description = element("div");
    description.append(element("strong", "", project.name), element("small", "muted", `${project.cloudName} · ${project.visibility === "public" ? "Publiczny" : "Prywatny"} · ${new Date(project.updatedAt).toLocaleString("pl-PL")}`));
    const actions = element("div", "row-actions");
    const share = element("button", "quiet", "Udostępnij");
    share.type = "button";
    share.setAttribute("aria-label", `Udostępnij projekt ${project.name}`);
    share.addEventListener("click", () => projectSharing.open(project));
    actions.append(share);
    if (project.cloudAvailable) {
      const open = element("a", "", "Otwórz projekt ↗");
      open.href = project.viewerUrl;
      open.setAttribute("aria-label", `Otwórz projekt ${project.name}`);
      actions.append(open);
    } else actions.append(element("span", "muted", "Chmura niedostępna"));
    const remove = element("button", "quiet", "Usuń zapis");
    remove.type = "button";
    remove.addEventListener("click", async () => {
      if (!window.confirm(`Usunąć zapis projektu „${project.name}”?`)) return;
      remove.disabled = true;
      try { await api(`/api/projects/${project.id}`, {method: "DELETE"}); await refresh(); }
      catch (error) { toast(error.message); remove.disabled = false; }
    });
    actions.append(remove);
    row.append(description, actions);
    container.append(row);
  }
}

async function refresh() {
  clearTimeout(timer);
  const version = ++refreshVersion;
  try {
    const [cloudData, jobData, projectData, collectionData] = await Promise.all([
      api("/api/clouds"), api("/api/jobs"), api("/api/projects"), api("/api/collections"),
    ]);
    if (version !== refreshVersion) return;
    clouds = cloudData.clouds;
    jobs = jobData.jobs;
    projects = projectData.projects;
    collections = collectionData.collections;
    collectionPanel.update(collections, clouds);
    importCollection.update(collections);
    render();
    renderProjects();
  } catch (error) {
    if (version === refreshVersion) byId("load_status").textContent = error.message;
  } finally {
    if (version === refreshVersion) timer = setTimeout(refresh, jobs.some(job => active(job.status)) ? 2000 : 10000);
  }
}
byId("search").addEventListener("input", render);
byId("status_filter").addEventListener("change", render);
for (const button of sortButtons) {
  button.addEventListener("click", () => {
    sortDirection = button.dataset.sort === sortColumn && sortDirection === "ascending" ? "descending" : "ascending";
    sortColumn = button.dataset.sort;
    render();
  });
}
document.addEventListener("visibilitychange", () => { if (!document.hidden) refresh(); });

const uploadFile = byId("upload_file");
const uploadDropzone = uploadFile.closest(".dropzone");
const uploadExtension = /\.(las|laz|ply|pts|ptx)$/i;
let uploadDragDepth = 0;

function resetUploadDrag() {
  uploadDragDepth = 0;
  uploadDropzone.classList.remove("is-dragover");
}

for (const type of ["dragenter", "dragover"]) {
  uploadDropzone.addEventListener(type, event => {
    if (!event.dataTransfer?.types.includes("Files")) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = uploading ? "none" : "copy";
    if (uploading) return;
    if (type === "dragenter") uploadDragDepth++;
    uploadDropzone.classList.add("is-dragover");
  });
}
uploadDropzone.addEventListener("dragleave", () => {
  uploadDragDepth = Math.max(0, uploadDragDepth - 1);
  if (!uploadDragDepth) resetUploadDrag();
});
uploadDropzone.addEventListener("drop", event => {
  if (!event.dataTransfer?.types.includes("Files")) return;
  event.preventDefault();
  resetUploadDrag();
  if (uploading) return;
  const files = event.dataTransfer.files;
  if (files.length !== 1) {
    byId("upload_status").textContent = "Przeciągnij jeden plik chmury naraz.";
    return;
  }
  if (!uploadExtension.test(files[0].name)) {
    byId("upload_status").textContent = "Wybierz plik LAS, LAZ, PLY, PTS lub PTX.";
    return;
  }
  uploadFile.files = files;
  uploadFile.dispatchEvent(new Event("change", {bubbles: true}));
});
byId("upload_dialog").addEventListener("close", resetUploadDrag);

uploadFile.addEventListener("change", () => {
  const file = uploadFile.files[0];
  if (!file) return;
  byId("upload_status").textContent = "";
  byId("file_label").textContent = `${file.name} · ${sizeLabel(file.size)}`;
  if (!byId("upload_name").value) byId("upload_name").value = file.name.replace(uploadExtension, "").slice(0, 120);
});
byId("upload_form").addEventListener("submit", event => {
  event.preventDefault();
  if (uploading) return;
  uploading = true;
  byId("upload_submit").disabled = true;
  byId("upload_progress").hidden = false;
  byId("upload_status").textContent = "Przesyłanie pliku…";
  const file = byId("upload_file").files[0];
  const form = new FormData(byId("upload_form"));
  const query = new URLSearchParams({filename: file.name, name: form.get("name"), visibility: form.get("visibility")});
  if (form.get("collectionId")) query.set("collectionId", form.get("collectionId"));
  resetUploadDrag();
  uploadFile.disabled = true;
  byId("upload_collection").disabled = true;
  const request = new XMLHttpRequest();
  // Stream large source files straight into the application's upload directory.
  request.open("POST", `/api/conversions?${query}`);
  request.setRequestHeader("Content-Type", "application/octet-stream");
  request.upload.addEventListener("progress", event => {
    if (event.lengthComputable) {
      const percent = Math.round(event.loaded / event.total * 100);
      byId("upload_progress").value = percent;
      byId("upload_status").textContent = percent === 100 ? "Sprawdzanie i zapisywanie pliku…" : `Przesyłanie: ${percent}%`;
    }
  });
  request.addEventListener("load", async () => {
    let data;
    try { data = JSON.parse(request.responseText); } catch { data = {error: "Serwer zwrócił nieprawidłową odpowiedź."}; }
    if (request.status === 202) {
      byId("upload_dialog").close();
      byId("upload_form").reset();
      importCollection.reset();
      byId("file_label").textContent = "LAS, LAZ, PLY, PTS lub PTX. Oryginał będzie dostępny do pobrania.";
      toast("Plik przesłany. Chmura oczekuje na konwersję.");
      await refresh();
    } else if (request.status === 401) {
      window.location.assign("/login");
    } else byId("upload_status").textContent = data.errors?.[0]?.message || data.error || "Upload nie powiódł się.";
  });
  request.addEventListener("error", () => { byId("upload_status").textContent = "Utracono połączenie z serwerem."; });
  request.addEventListener("loadend", () => {
    uploading = false;
    byId("upload_submit").disabled = byId("upload_collection").disabled = uploadFile.disabled = false;
  });
  request.send(file);
});

for (const [name, action] of [
  ["edit", async cloud => api(`/api/clouds/${cloud.id}`, json("PATCH", {name: byId("edit_name").value, visibility: byId("edit_visibility").value}))],
  ["delete", async cloud => api(`/api/clouds/${cloud.id}`, {method: "DELETE"})],
]) {
  byId(`${name}_form`).addEventListener("submit", async event => {
    event.preventDefault();
    const submit = event.target.querySelector('[type="submit"]');
    submit.disabled = true;
    try {
      await action(selected);
      byId(`${name}_dialog`).close();
      toast(name === "edit" ? "Zmiany zapisane." : "Chmura została usunięta.");
      await refresh();
    } catch (error) { byId(`${name}_status`).textContent = error.message; }
    finally { submit.disabled = false; }
  });
}
byId("logout").addEventListener("click", async () => {
  try { await api("/api/auth/logout", {method: "POST"}); window.location.assign("/login"); }
  catch (error) { toast(error.message); }
});

async function initialize() {
  try {
    const [account, health] = await Promise.all([api("/api/auth/me"), api("/api/health")]);
    byId("account_email").textContent = account.user.email;
    if (!health.converterAvailable) {
      byId("add_cloud").disabled = byId("empty_upload").disabled = true;
      toast("PotreeConverter jest niedostępny. Istniejące chmury można nadal otwierać.");
    }
    await refresh();
  } catch (error) { byId("load_status").textContent = error.message; }
}
initialize();

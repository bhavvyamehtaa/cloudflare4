const apiInput = document.querySelector("#apiUrl");
const userInput = document.querySelector("#userId");
const limitInput = document.querySelector("#limit");
const refreshButton = document.querySelector("#refreshButton");
const summary = document.querySelector("#summary");

const storedApiUrl = localStorage.getItem("myndrayaApiUrl") || "";
apiInput.value = storedApiUrl;

refreshButton.addEventListener("click", loadDataset);
apiInput.addEventListener("change", () => localStorage.setItem("myndrayaApiUrl", apiInput.value.trim()));

async function loadDataset() {
  const apiUrl = apiInput.value.trim().replace(/\/$/, "");
  if (!apiUrl) {
    summary.innerHTML = '<span class="error">Enter the Worker API URL first.</span>';
    return;
  }

  const params = new URLSearchParams();
  if (userInput.value.trim()) params.set("user_name", userInput.value.trim());
  params.set("limit", limitInput.value || "100");

  summary.textContent = "Loading...";
  try {
    const response = await fetch(`${apiUrl}/api/dataset?${params}`);
    if (!response.ok) throw new Error(`API returned ${response.status}`);
    const data = await response.json();
    renderSummary(data);
    renderTable("#readingsTable", data.readings || [], [
      ["recorded_at", "Recorded"],
      ["user_name", "Name"],
      ["gender", "Gender"],
      ["heart_rate", "HR"],
      ["spo2", "SpO2"],
      ["accelerometer_x", "Accel X"],
      ["accelerometer_y", "Accel Y"],
      ["accelerometer_z", "Accel Z"],
      ["movement_level", "Movement"],
      ["steps", "Steps"]
    ]);
    renderTable("#mediaTable", data.media || [], [
      ["captured_at", "Captured"],
      ["user_name", "Name"],
      ["media_type", "Type"],
      ["file_name", "File"],
      ["public_url", "Link"],
      ["r2_key", "R2 Key"]
    ]);
    renderTable("#aiTable", data.aiResults || [], [
      ["processed_at", "Processed"],
      ["user_name", "Name"],
      ["media_id", "Media"],
      ["model_name", "Model"],
      ["result_label", "Result"],
      ["confidence", "Confidence"],
      ["r2_key", "R2 Key"]
    ]);
  } catch (error) {
    summary.innerHTML = `<span class="error">${escapeHtml(error.message)}</span>`;
  }
}

function renderSummary(data) {
  summary.innerHTML = `
    <span class="metric"><strong>${(data.readings || []).length}</strong><span>readings</span></span>
    <span class="metric"><strong>${(data.media || []).length}</strong><span>media files</span></span>
    <span class="metric"><strong>${(data.aiResults || []).length}</strong><span>AI/ML results</span></span>
  `;
}

function renderTable(selector, rows, columns) {
  const table = document.querySelector(selector);
  const header = `<thead><tr>${columns.map(([, label]) => `<th>${label}</th>`).join("")}</tr></thead>`;
  const body = rows.length
    ? rows.map((row) => `<tr>${columns.map(([key]) => `<td>${formatCell(key, row[key])}</td>`).join("")}</tr>`).join("")
    : `<tr><td colspan="${columns.length}">No data yet</td></tr>`;
  table.innerHTML = `${header}<tbody>${body}</tbody>`;
}

function formatCell(key, value) {
  if (value === null || value === undefined || value === "") return "";
  if (key.endsWith("_at") || key === "recorded_at" || key === "captured_at" || key === "processed_at") {
    return formatIndiaTime(value);
  }
  if (key === "public_url") {
    return `<a href="${escapeAttribute(value)}" target="_blank" rel="noreferrer">Open</a>`;
  }
  return escapeHtml(String(value));
}

function formatIndiaTime(ms) {
  return new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata",
    dateStyle: "short",
    timeStyle: "medium"
  }).format(new Date(Number(ms)));
}

function escapeHtml(value) {
  return value.replace(/[&<>"']/g, (char) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#039;"
  })[char]);
}

function escapeAttribute(value) {
  return escapeHtml(String(value));
}

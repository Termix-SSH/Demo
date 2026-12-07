console.error("frame failed to load data");
window.addEventListener("DOMContentLoaded", () => {
  const t = document.createElement("li");
  t.setAttribute("data-sonner-toast", "");
  t.setAttribute("data-type", "error");
  t.textContent = "Could not reach the host";
  document.body.appendChild(t);
});

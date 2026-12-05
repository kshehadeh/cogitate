// Optional enhancements. Reading, navigation, and downloads work without JavaScript.
const links = [...document.querySelectorAll('.sidebar nav a[href^="#"]')];
const sections = links.map((link) => document.querySelector(link.getAttribute("href"))).filter(Boolean);

function updateCurrentSection() {
  const offset = document.querySelector(".site-header").offsetHeight + 28;
  const current = sections.filter((section) => section.getBoundingClientRect().top <= offset).at(-1) || sections[0];
  for (const link of links) {
    if (link.hash === `#${current.id}`) link.setAttribute("aria-current", "location");
    else link.removeAttribute("aria-current");
  }
}

let scheduled = false;
window.addEventListener("scroll", () => {
  if (scheduled) return;
  scheduled = true;
  requestAnimationFrame(() => {
    updateCurrentSection();
    scheduled = false;
  });
}, { passive: true });
window.addEventListener("resize", updateCurrentSection);
updateCurrentSection();

if (window.isSecureContext && navigator.clipboard) {
  document.querySelectorAll("pre > code").forEach((code, index) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "copy-button";
    button.textContent = "Copy";
    button.setAttribute("aria-label", `Copy code example ${index + 1}`);
    button.setAttribute("aria-live", "polite");
    button.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(code.textContent);
        button.textContent = "Copied";
      } catch {
        button.textContent = "Select to copy";
      }
      setTimeout(() => { button.textContent = "Copy"; }, 2000);
    });
    code.parentElement.append(button);
  });
}

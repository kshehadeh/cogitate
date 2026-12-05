"use client";

import { useEffect } from "react";

export function NavigationHighlights() {
  useEffect(() => {
    const links = [...document.querySelectorAll<HTMLAnchorElement>('.sidebar nav a[href^="#"]')];
    const sections = links.map((link) => document.getElementById(link.hash.slice(1))).filter((section) => section !== null);
    if (!sections.length) return;
    let frame = 0;

    function update() {
      frame = 0;
      const offset = (document.querySelector<HTMLElement>(".site-header")?.offsetHeight || 0) + 28;
      const current = sections.filter((section) => section.getBoundingClientRect().top <= offset).at(-1) || sections[0];
      for (const link of links) {
        if (link.hash === `#${current.id}`) link.setAttribute("aria-current", "location");
        else link.removeAttribute("aria-current");
      }
    }

    function schedule() {
      if (!frame) frame = requestAnimationFrame(update);
    }

    update();
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    window.addEventListener("hashchange", schedule);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      window.removeEventListener("hashchange", schedule);
    };
  }, []);

  return null;
}

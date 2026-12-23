import { useCallback, useRef, useState } from "react";
import { ARCH_PRIME_URL } from "../config/links";
import { STORY_CHAPTERS } from "../data/content";
import { clamp01, useScrollProgress } from "../motion/useScrollProgress";
import { ArchMark } from "./ArchMark";
import { ArrowUpRightIcon } from "./Icons";

export function PrimeStory() {
  const runwayRef = useRef<HTMLElement | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);

  const handleProgress = useCallback((progress: number) => {
    if (window.innerWidth <= 900) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const count = STORY_CHAPTERS.length;
    const raw = Math.floor(clamp01(progress) * count);
    const next = Math.min(raw, count - 1);
    setActiveIndex((prev) => (prev === next ? prev : next));
  }, []);

  useScrollProgress(runwayRef, {
    mode: "sticky",
    cssVar: "--p",
    onProgress: handleProgress,
  });

  function jumpToChapter(index: number) {
    setActiveIndex(index);
    const el = runwayRef.current;
    if (!el) return;

    const isDesktop = window.innerWidth > 900;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (!isDesktop) return;

    const rect = el.getBoundingClientRect();
    const sectionTop = rect.top + window.scrollY;
    const travel = Math.max(el.offsetHeight - window.innerHeight, 0);
    const targetProgress = (index + 0.12) / STORY_CHAPTERS.length;
    const targetY = sectionTop + travel * targetProgress;

    window.scrollTo({
      top: targetY,
      behavior: reduced ? "auto" : "smooth",
    });
  }

  const current = STORY_CHAPTERS[activeIndex] ?? STORY_CHAPTERS[0];

  return (
    <section id="overview" ref={runwayRef} className="story-runway">
      <div className="story-sticky">
        <div className="story-parallax-glow" aria-hidden="true" />
        <div className="story-parallax-numeral" aria-hidden="true">
          {current.numeral}
        </div>

        <div className="container story-grid">
          <div className="story-narrative">
            <div className="story-nav-rail" role="tablist" aria-label="Product walkthrough">
              {STORY_CHAPTERS.map((chapter, idx) => {
                const isActive = idx === activeIndex;
                return (
                  <button
                    key={chapter.id}
                    type="button"
                    role="tab"
                    aria-selected={isActive}
                    className={`story-rail-btn${isActive ? " is-active" : ""}`}
                    onClick={() => jumpToChapter(idx)}
                  >
                    <span className="story-rail-bar" aria-hidden="true" />
                    <span className="story-rail-numeral">{chapter.numeral}</span>
                    <span className="story-rail-dot" aria-hidden="true">&middot;</span>
                    <span>{chapter.label}</span>
                  </button>
                );
              })}
            </div>

            <div className="story-copy-panel" role="tabpanel">
              <p className="editorial-kicker">
                <span className="kicker-numeral">{current.numeral}</span>
                <span className="kicker-sep" aria-hidden="true">&middot;</span>
                <span>{current.kicker}</span>
              </p>
              <h2 className="story-headline">{current.headline}</h2>
              <p className="story-body">{current.body}</p>

              <ul className="story-spec-list">
                {current.specs.map((spec) => (
                  <li key={spec} className="story-spec-item">
                    {spec}
                  </li>
                ))}
              </ul>

              <div className="story-link-row">
                <a
                  href={ARCH_PRIME_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="editorial-link"
                >
                  <span>Open app.arch.network</span>
                  <ArrowUpRightIcon size={15} />
                </a>
              </div>
            </div>
          </div>

          <div className="story-device-column">
            <div className="story-device-zoom">
              <div className="story-device-bezel">
                <div className="browser-bezel-bar" aria-hidden="true">
                  <div className="bezel-dots">
                    <span />
                    <span />
                    <span />
                  </div>
                  <div className="bezel-origin">
                    <ArchMark size={11} framed={false} />
                    <span>Arch Prime</span>
                  </div>
                  <div className="bezel-ext-chip">
                    <ArchMark size={11} framed={false} />
                  </div>
                </div>

                <div className="story-screen-stack">
                  {STORY_CHAPTERS.map((chapter, idx) => (
                    <img
                      key={chapter.id}
                      src={chapter.image}
                      alt={chapter.imageAlt}
                      width={400}
                      height={640}
                      className={`story-screen-img${idx === activeIndex ? " is-visible" : ""}`}
                      aria-hidden={idx !== activeIndex}
                    />
                  ))}
                </div>
              </div>
            </div>

            <div className="story-progress-track" aria-hidden="true">
              <div className="story-progress-fill" />
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

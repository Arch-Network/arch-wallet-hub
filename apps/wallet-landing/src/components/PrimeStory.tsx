import { useCallback, useEffect, useRef, useState } from "react";
import { ARCH_PRIME_URL } from "../config/links";
import { STORY_CHAPTERS } from "../data/content";
import { clamp01, useScrollProgress } from "../motion/useScrollProgress";
import { ArchMark } from "./ArchMark";
import { ArrowUpRightIcon } from "./Icons";

export function PrimeStory() {
  const runwayRef = useRef<HTMLElement | null>(null);
  const imgRefs = useRef<Record<string, HTMLImageElement | null>>({});
  const scrollLockRef = useRef<{
    targetY: number;
    until: number;
  } | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const [loadedImages, setLoadedImages] = useState<Record<string, boolean>>({});

  const markLoaded = useCallback((id: string) => {
    setLoadedImages((prev) => (prev[id] ? prev : { ...prev, [id]: true }));
  }, []);

  useEffect(() => {
    for (const chapter of STORY_CHAPTERS) {
      const img = imgRefs.current[chapter.id];
      if (img && img.complete && img.naturalWidth > 0) {
        markLoaded(chapter.id);
      }
    }
  }, [markLoaded]);

  useEffect(() => {
    const clearLock = () => {
      scrollLockRef.current = null;
    };
    window.addEventListener("wheel", clearLock, { passive: true });
    window.addEventListener("touchstart", clearLock, { passive: true });
    return () => {
      window.removeEventListener("wheel", clearLock);
      window.removeEventListener("touchstart", clearLock);
    };
  }, []);

  const handleProgress = useCallback((progress: number) => {
    if (window.innerWidth <= 900) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

    const lock = scrollLockRef.current;
    if (lock) {
      const arrived = Math.abs(window.scrollY - lock.targetY) <= 18;
      const expired = performance.now() >= lock.until;
      if (!arrived && !expired) {
        return;
      }
      scrollLockRef.current = null;
    }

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

    if (!reduced) {
      scrollLockRef.current = {
        targetY,
        until: performance.now() + 950,
      };
    }

    window.scrollTo({
      top: targetY,
      behavior: reduced ? "auto" : "smooth",
    });
  }

  const current = STORY_CHAPTERS[activeIndex] ?? STORY_CHAPTERS[0];
  const isCurrentLoaded = Boolean(loadedImages[current.id]);

  return (
    <section id="overview" ref={runwayRef} className="story-runway">
      <div className="story-sticky">
        <div className="story-parallax-glow" aria-hidden="true" />
        <div className="story-parallax-numeral" aria-hidden="true">
          {current.numeral}
        </div>

        <div className="container story-grid">
          <div className="story-narrative">
            <h2 className="story-section-title">
              Designed around how you use Arch Prime
            </h2>

            <div className="story-nav-rail" role="tablist" aria-label="Product walkthrough">
              {STORY_CHAPTERS.map((chapter, idx) => {
                const isActive = idx === activeIndex;
                return (
                  <button
                    key={chapter.id}
                    id={`story-tab-${chapter.id}`}
                    type="button"
                    role="tab"
                    aria-selected={isActive}
                    aria-controls={`story-panel-${chapter.id}`}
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

            <div className="story-copy-panel">
              <div className="story-copy-stack">
                {STORY_CHAPTERS.map((chapter, idx) => {
                  const isActive = idx === activeIndex;
                  return (
                    <div
                      key={chapter.id}
                      id={`story-panel-${chapter.id}`}
                      role="tabpanel"
                      aria-labelledby={`story-tab-${chapter.id}`}
                      aria-hidden={!isActive}
                      className={`story-copy-slide${isActive ? " is-active" : ""}`}
                    >
                      <p className="editorial-kicker">
                        <span className="kicker-numeral">{chapter.numeral}</span>
                        <span className="kicker-sep" aria-hidden="true">&middot;</span>
                        <span>{chapter.kicker}</span>
                      </p>
                      <h3 className="story-headline">{chapter.headline}</h3>
                      <p className="story-body">{chapter.body}</p>

                      <ul className="story-spec-list">
                        {chapter.specs.map((spec) => (
                          <li key={spec} className="story-spec-item">
                            {spec}
                          </li>
                        ))}
                      </ul>
                    </div>
                  );
                })}
              </div>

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
                  {!isCurrentLoaded ? (
                    <div className="story-screen-placeholder" aria-hidden="true" />
                  ) : null}
                  {STORY_CHAPTERS.map((chapter, idx) => {
                    const isVisible = idx === activeIndex;
                    return (
                      <img
                        key={chapter.id}
                        ref={(node) => {
                          imgRefs.current[chapter.id] = node;
                        }}
                        src={chapter.image}
                        alt={chapter.imageAlt}
                        width={400}
                        height={640}
                        loading="eager"
                        decoding="sync"
                        onLoad={() => markLoaded(chapter.id)}
                        onError={() => markLoaded(chapter.id)}
                        className={`story-screen-img${isVisible ? " is-visible" : ""}`}
                        aria-hidden={!isVisible}
                      />
                    );
                  })}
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

import { useState, useEffect, useRef, MouseEvent } from "react";
import styles from "@styles/Navbar.module.css";

const Navbar = () => {
  const [isOpen, setIsOpen] = useState(false);
  const cancelScroll = useRef<(() => void) | null>(null);

  useEffect(() => {
    const interrupt = () => cancelScroll.current?.();
    window.addEventListener("wheel", interrupt, { passive: true });
    window.addEventListener("touchstart", interrupt, { passive: true });
    window.addEventListener("keydown", interrupt);
    return () => {
      interrupt();
      window.removeEventListener("wheel", interrupt);
      window.removeEventListener("touchstart", interrupt);
      window.removeEventListener("keydown", interrupt);
    };
  }, []);

  const navigate = (event: MouseEvent<HTMLElement>) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const link = (event.target as Element).closest<HTMLAnchorElement>('a[href^="#"]');
    if (!link) return;
    const hash = link.getAttribute("href")!;
    const target = hash === "#" ? document.documentElement : document.getElementById(hash.slice(1));
    if (!target) return;
    event.preventDefault();
    cancelScroll.current?.();
    setIsOpen(false);
    const root = document.documentElement;
    const previousBehavior = root.style.scrollBehavior;
    root.style.scrollBehavior = "auto";
    const start = window.scrollY;
    const headerHeight = event.currentTarget.getBoundingClientRect().height;
    const margin = Math.max(headerHeight + 16, parseFloat(getComputedStyle(target).scrollMarginTop) || 0);
    const max = Math.max(0, root.scrollHeight - window.innerHeight);
    const end = hash === "#" ? 0 : Math.max(0, Math.min(max, start + target.getBoundingClientRect().top - margin));
    const distance = end - start;
    const duration = Math.min(1550, 850 + Math.abs(distance) * .16);
    const started = performance.now();
    let frame = 0;
    const stop = () => {
      cancelAnimationFrame(frame);
      root.style.scrollBehavior = previousBehavior;
      cancelScroll.current = null;
    };
    cancelScroll.current = stop;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const scroll = (time: number) => {
      const progress = reduced ? 1 : Math.min(1, (time - started) / duration);
      const ease = progress < .5 ? 4 * progress ** 3 : 1 - (-2 * progress + 2) ** 3 / 2;
      window.scrollTo({ top: start + distance * ease, behavior: "auto" });
      if (progress < 1) frame = requestAnimationFrame(scroll);
      else {
        stop();
        if (window.location.hash !== hash) history.pushState(history.state, "", hash);
      }
    };
    frame = requestAnimationFrame(scroll);
  };

  const toggleMenu = () => {
    setIsOpen(!isOpen);
  };

  useEffect(() => {
    const handleResize = () => {
      if (window.innerWidth > 768 && isOpen) {
        setIsOpen(false);
      }
    };

    window.addEventListener("resize", handleResize);
    return () => {
      window.removeEventListener("resize", handleResize);
    };
  }, [isOpen]);

  return (
    <header className={styles.wrapper} onClick={navigate}>
      <div className={styles.navbar}>
        <button className={styles.burger} onClick={toggleMenu}>
          <svg
            xmlns="http://www.w3.org/2000/svg"
            width="24"
            height="24"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <line x1="3" y1="6" x2="21" y2="6"></line>
            <line x1="3" y1="12" x2="21" y2="12"></line>
            <line x1="3" y1="18" x2="21" y2="18"></line>
          </svg>
        </button>
        <div className={styles.navname}>
          <a href="#">
            <span className={styles.logoMark}>st</span>
          </a>
        </div>
        <div className={styles.menu}>
          <ul className={isOpen ? styles.menucontentOpen : styles.menucontent}>
            <li>
              <a href="#aboutme">about</a>
            </li>
            <li>
              <a href="#projects">projects</a>
            </li>
            <li>
              <a href="#contact">contact</a>
            </li>
          </ul>
        </div>
        <div className={styles.rightContent}></div>
      </div>
    </header>
  );
};

export default Navbar;

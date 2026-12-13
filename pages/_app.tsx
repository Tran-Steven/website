import "@styles/globals.css";
import type { AppProps } from "next/app";
import Navbar from "@components/Navbar";
import Footer from "@components/Footer";
export default function App({ Component, pageProps, router }: AppProps) {
  if (router.pathname === "/review") return <Component {...pageProps} />;
  return (
    <>
      <Navbar />

      <Component {...pageProps} />

      <Footer />
    </>
  );
}

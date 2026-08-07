// Vite handles CSS side-effect imports (`import "./style.css"`) natively at
// build time by inlining a <style> tag; this just satisfies `tsc`.
declare module "*.css";

/**
 * AkharStudioWebDemo.tsx - Main Reusable Component for Akhar Studio Web Demo
 *
 * Can be embedded in React marketing websites, documentation, or interactive landing pages:
 *
 * @example
 * ```tsx
 * import { AkharStudioWebDemo } from './components/AkharStudioWebDemo';
 *
 * export function MarketingDemoSection() {
 *   return (
 *     <div className="w-full max-w-6xl h-[750px] mx-auto rounded-2xl overflow-hidden shadow-2xl border border-white/10">
 *       <AkharStudioWebDemo />
 *     </div>
 *   );
 * }
 * ```
 */

import { App, AkharStudioWebDemoProps } from '../App';

export { App, type AkharStudioWebDemoProps };
export const AkharStudioWebDemo = App;
export default AkharStudioWebDemo;

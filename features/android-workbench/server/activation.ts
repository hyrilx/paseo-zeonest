import type { AndroidWorkbenchService } from "./service";

let activeService: AndroidWorkbenchService | null = null;
let generation = 0;

export function getActiveService(): { service: AndroidWorkbenchService; generation: number } | null {
  if (!activeService || activeService.isClosed()) return null;
  return { service: activeService, generation };
}

export function activateService(service: AndroidWorkbenchService): () => void {
  generation += 1;
  const ownGen = generation;
  activeService = service;
  return () => {
    if (activeService === service && generation === ownGen) {
      activeService = null;
      generation += 1;
    }
    service.close();
  };
}

export function isGenerationCurrent(expectedGen: number, service: AndroidWorkbenchService): boolean {
  return activeService === service && generation === expectedGen && !service.isClosed();
}

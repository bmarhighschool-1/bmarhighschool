let runtimeApiAvailable = false;

export function setApiAvailableFlag(available: boolean): void {
  runtimeApiAvailable = available;
}

export function getApiAvailable(): boolean {
  return runtimeApiAvailable;
}

export function isJsonResponse(resp: Response): boolean {
  const ct = resp.headers.get('content-type') || '';
  return ct.toLowerCase().includes('application/json');
}

export async function readJsonResponse<T>(resp: Response): Promise<T | null> {
  if (!isJsonResponse(resp)) return null;
  try {
    return (await resp.json()) as T;
  } catch {
    return null;
  }
}

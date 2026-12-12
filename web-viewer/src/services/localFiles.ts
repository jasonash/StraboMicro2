/**
 * The viewer opened from files on the device (a file: address), as the Field
 * app shows a downloaded project offline in a web view. fetch() does not read
 * file: addresses there, XMLHttpRequest does (the web view allows the page
 * its own folder), and an image asked for with crossOrigin is refused.
 */

export const fromLocalFiles = window.location.protocol === 'file:';

/** The JSON at url, or null when it is not there or is not JSON */
export async function readJson<T>(url: string): Promise<T | null> {
  if (!fromLocalFiles) {
    const response = await fetch(url).catch(() => null);
    if (!response?.ok) return null;
    return response.json().catch(() => null);
  }
  return new Promise((resolve) => {
    const request = new XMLHttpRequest();
    request.open('GET', url);
    request.onload = () => {
      // A file: answer has status 0
      if (request.status !== 0 && request.status !== 200) return resolve(null);
      try {
        resolve(JSON.parse(request.responseText));
      } catch {
        resolve(null);
      }
    };
    request.onerror = () => resolve(null);
    request.send();
  });
}

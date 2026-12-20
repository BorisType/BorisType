import { HcmHttp } from "./http.js";
import { WshcmRequestError, WshcmSoapFault } from "./exceptions.js";
import { renderRequest, parseResponse } from "./soap-utils.js";
import type { WshcmClientOptions, WshcmRequestOptions, WshcmValue } from "./types.js";

/** Internal administrative session, scoped to a single Kestrel installation. */
export class InstallerSoap extends HcmHttp {
  constructor(options: WshcmClientOptions) {
    super(options, true);
  }

  async initialize(options: WshcmRequestOptions = {}) {
    this.cookies = new Map();
    const { status } = await this.request("/spxml_web/main.htm", "GET", options);
    if (status !== 200) throw new WshcmRequestError("http", `HCM returned HTTP ${status}`, status);
  }

  async callMethod(lib: string, method: string, methodArgs: WshcmValue[] = [], options: WshcmRequestOptions = {}) {
    const headers = {
      accept: "*/*",
      "accept-language": "ru-RU,ru;q=0.9,en-US;q=0.8,en;q=0.7",
      "cache-control": "no-cache",
      "content-type": "application/soap+xml; charset=UTF-8",
      pragma: "no-cache",
      "x-spxml-client": "SP-XML Web client 1.0",
    };

    const body = renderRequest(lib, method, methodArgs);
    const response = await this.request("/api/spxml/CallMethod", "POST", options, headers, body);
    if (response.status < 200 || response.status >= 300) {
      try {
        const media = response.headers["content-type"]?.split(";", 1)[0].trim().toLowerCase();
        parseResponse(response.data, response.status === 500 && media === "application/soap+xml");
      } catch (error) {
        if (error instanceof WshcmSoapFault) throw error;
      }
      throw new WshcmRequestError("http", `HCM returned HTTP ${response.status}`, response.status);
    }
    return parseResponse(response.data);
  }
}

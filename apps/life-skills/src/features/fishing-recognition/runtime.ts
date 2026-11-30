import "server-only";
import { identityRuntime } from "../identity/runtime.ts";
import { tripRuntimeConfig } from "../individual-trips/config.ts";
import { IndividualTripStore } from "../individual-trips/store.ts";
import { FishingRecognition } from "./service.ts";
import { FishingRecognitionHttp } from "./http.ts";

export async function fishingRecognitionRuntime() {
  const identity = await identityRuntime(),
    config = tripRuntimeConfig(process.env, identity.config);
  const service = new FishingRecognition(
    new IndividualTripStore(
      identity.store,
      identity.config,
      config,
      identity.clock,
    ),
  );
  return new FishingRecognitionHttp({
    service,
    sessions: identity.services.sessions,
    limits: identity.services.limits,
  });
}

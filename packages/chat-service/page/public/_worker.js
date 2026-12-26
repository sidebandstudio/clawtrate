// The page in front of the service: it holds nothing and passes on what came, as it came.
export default {
  fetch: (request, env) => env.SERVICE.fetch(request),
};

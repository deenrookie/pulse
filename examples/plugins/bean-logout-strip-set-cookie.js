// Remove all Set-Cookie headers from this logout response before delivery.
plugin = {
  name: "Bean logout: strip Set-Cookie",
  version: "1.0",
  description: "Suppress response cookies from bean.tencent.com logout only",
};

function onResponse(ctx) {
  var url = pulse.url.parse(ctx.request.url);
  if (url.scheme.toLowerCase() !== "https" ||
      url.host.toLowerCase() !== "bean.tencent.com" ||
      (url.port !== "" && url.port !== "443") ||
      url.path !== "/api/v1/accounts/logout/") {
    return;
  }

  pulse.headers.remove(ctx.response, "Set-Cookie");
}

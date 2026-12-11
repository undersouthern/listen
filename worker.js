export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    let pathname = url.pathname;
    const cache = caches.default;

    // Helper kiểm tra cookie đăng nhập
    const cookieHeader = request.headers.get("Cookie") || "";
    const isAuthenticated = cookieHeader.includes("us_admin_auth=authenticated");

    // 1. Xử lý API Đăng nhập (/api/login)
    if (request.method === "POST" && pathname === "/api/login") {
      try {
        const formData = await request.formData();
        const email = formData.get("email");
        const pass = formData.get("pass");

        // Kiểm tra thông tin trong bảng admin
        const adminUser = await env.DB.prepare(
          "SELECT * FROM admin WHERE email = ? AND pass = ?"
        ).bind(email, pass).first();

        if (!adminUser) {
          return new Response(JSON.stringify({ success: false, error: "Email hoặc mật khẩu không chính xác!" }), {
            status: 401,
            headers: { "Content-Type": "application/json; charset=UTF-8", "Access-Control-Allow-Origin": "*" }
          });
        }

        // Đăng nhập thành công, thiết lập Cookie (tồn tại trong 7 ngày)
        const headers = new Headers({
          "Content-Type": "application/json; charset=UTF-8",
          "Access-Control-Allow-Origin": "*",
          "Set-Cookie": "us_admin_auth=authenticated; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=604800"
        });

        return new Response(JSON.stringify({ success: true }), { headers });
      } catch (err) {
        return new Response(JSON.stringify({ success: false, error: err.message }), {
          status: 500,
          headers: { "Content-Type": "application/json; charset=UTF-8", "Access-Control-Allow-Origin": "*" }
        });
      }
    }

    // 2. Bảo vệ các trang yêu cầu đăng nhập: /dashboard, /create, /update (bao gồm cả đường dẫn gốc "/")
    const isRootOrDashboard = pathname === "/" || pathname === "" || pathname === "/dashboard" || pathname.startsWith("/dashboard/");
    const isCreateOrUpdate = pathname === "/create" || pathname.startsWith("/create/") || pathname === "/update" || pathname.startsWith("/update/");

    if ((isRootOrDashboard || isCreateOrUpdate) && !isAuthenticated) {
      return Response.redirect(new URL("/signin", request.url), 302);
    }

    // 3. Xử lý API tạo smart-link từ form Create (/api/create)
    if (request.method === "POST" && pathname === "/api/create") {
      if (!isAuthenticated) {
        return new Response(JSON.stringify({ success: false, error: "Unauthorized" }), {
          status: 401,
          headers: { "Content-Type": "application/json; charset=UTF-8", "Access-Control-Allow-Origin": "*" }
        });
      }

      try {
        // Đảm bảo Database D1 đã được đánh Index để tốc độ truy vấn luôn nhanh nhất khi có hàng trăm nghìn bài
        await env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_landing_url_release ON landing_page(url_release)").run();
        await env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_landing_id_title ON landing_page(id_title)").run();

        const formData = await request.formData();
        const title = formData.get("title");
        let customUrl = formData.get("url_release");

        let url_release = "";
        let id_title = "";

        if (customUrl && customUrl.trim() !== "") {
          url_release = customUrl.trim();
          id_title = formData.get("id_title") ? formData.get("id_title").trim() : url_release;
        } else {
          function generateRandomVNCode() {
            const randomNum = Math.floor(10000 + Math.random() * 90000);
            return `VN${randomNum}`;
          }

          let uniqueCode = '';
          let isDuplicate = true;
          while (isDuplicate) {
            uniqueCode = generateRandomVNCode();
            const existing = await env.DB.prepare(
              "SELECT id_title FROM landing_page WHERE id_title = ? OR url_release = ?"
            ).bind(uniqueCode, uniqueCode).first();

            if (!existing) {
              isDuplicate = false;
            }
          }

          url_release = uniqueCode;
          id_title = uniqueCode;
        }

        const url_spotify = formData.get("url_spotify");
        const url_apple_music_music = formData.get("url_apple_music_music");
        const url_amazon_music = formData.get("url_amazon_music");
        const url_itune = formData.get("url_itune");
        const url_tidal = formData.get("url_tidal");
        const url_deezer = formData.get("url_deezer");
        const url_youtube = formData.get("url_youtube");
        const url_youtube_music = formData.get("url_youtube_music");

        let cover_url = "";
        const coverImage = formData.get("cover_image");
        if (coverImage && typeof coverImage === "object" && coverImage.size > 0) {
          const safeName = coverImage.name.replace(/[^a-zA-Z0-9_.-]/g, '_');
          const fileName = `covers/${Date.now()}-${safeName}`;

          const arrayBuffer = await coverImage.arrayBuffer();
          await env.MY_BUCKET.put(fileName, arrayBuffer, {
            httpMetadata: {
              contentType: coverImage.type,
              cacheControl: "public, max-age=31536000, immutable"
            }
          });

          const r2PublicDomain = "https://pub-3e105cf90fc140c484fbb8ece9b4271b.r2.dev";
          cover_url = `${r2PublicDomain}/${fileName}`;
        }

        await env.DB.prepare(`
          INSERT INTO landing_page (
            id_title, title, cover_url, 
            url_spotify, url_apple_music_music, url_amazon_music, 
            url_itune, url_tidal, url_deezer, url_youtube, 
            url_youtube_music, url_release
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).bind(
          id_title, title, cover_url,
          url_spotify, url_apple_music_music, url_amazon_music,
          url_itune, url_tidal, url_deezer, url_youtube,
          url_youtube_music, url_release
        ).run();

        // Xóa cache HTML cũ nếu slug từng bị truy cập trước khi tạo
        const pageCacheUrl = `${url.origin}/${encodeURIComponent(url_release)}`;
        await cache.delete(new Request(pageCacheUrl));

        return new Response(JSON.stringify({ success: true, url_release }), {
          headers: { "Content-Type": "application/json; charset=UTF-8", "Access-Control-Allow-Origin": "*" }
        });
      } catch (error) {
        return new Response(JSON.stringify({ success: false, error: error.message }), {
          status: 500,
          headers: { "Content-Type": "application/json; charset=UTF-8", "Access-Control-Allow-Origin": "*" }
        });
      }
    }

    // 4. Xử lý API lấy danh sách các release (/api/releases) kèm hỗ trợ tìm kiếm & giới hạn phân trang
    if (request.method === "GET" && pathname === "/api/releases") {
      try {
        const keyword = url.searchParams.get("q");
        const limit = parseInt(url.searchParams.get("limit") || "1000", 10);
        const offset = parseInt(url.searchParams.get("offset") || "0", 10);

        let query = "SELECT title, url_release FROM landing_page ORDER BY rowid DESC LIMIT ? OFFSET ?";
        let params = [limit, offset];

        if (keyword && keyword.trim() !== "") {
          const searchPattern = `%${keyword.trim()}%`;
          query = "SELECT title, url_release FROM landing_page WHERE title LIKE ? OR url_release LIKE ? ORDER BY rowid DESC LIMIT ? OFFSET ?";
          params = [searchPattern, searchPattern, limit, offset];
        }

        const { results } = await env.DB.prepare(query).bind(...params).all();

        return new Response(JSON.stringify(results || []), {
          headers: {
            "Content-Type": "application/json; charset=UTF-8",
            "Access-Control-Allow-Origin": "*",
            "Cache-Control": "no-store"
          }
        });
      } catch (err) {
        return new Response(JSON.stringify({ error: err.message }), {
          status: 500,
          headers: { "Content-Type": "application/json; charset=UTF-8", "Access-Control-Allow-Origin": "*" }
        });
      }
    }

    // 5. Xử lý API lấy thông tin bài hát theo slug (/api/release/:slug) - Tích hợp Cloudflare Edge Cache + Indexing
    if (request.method === "GET" && pathname.startsWith("/api/release/")) {
      const slug = decodeURIComponent(pathname.split("/").pop());
      const cacheKey = new Request(url.toString(), request);

      // Kiểm tra xem dữ liệu bài hát đã có sẵn trong Edge Cache chưa
      let cachedResponse = await cache.match(cacheKey);
      if (cachedResponse) {
        return cachedResponse;
      }

      try {
        // Sử dụng .first() kết hợp Index để tốc độ truy vấn D1 đạt mức mili-giây
        const record = await env.DB.prepare(
          "SELECT * FROM landing_page WHERE url_release = ?"
        ).bind(slug).first();

        if (!record) {
          return new Response(JSON.stringify({ error: "Not found" }), {
            status: 404,
            headers: { "Content-Type": "application/json; charset=UTF-8", "Access-Control-Allow-Origin": "*" }
          });
        }

        const response = new Response(JSON.stringify(record), {
          headers: {
            "Content-Type": "application/json; charset=UTF-8",
            "Access-Control-Allow-Origin": "*",
            "Cache-Control": "public, max-age=3600, s-maxage=86400, stale-while-revalidate=604800"
          }
        });

        // Lưu phản hồi vào Cloudflare Edge Cache mà không làm chậm luồng trả kết quả
        if (ctx && ctx.waitUntil) {
          ctx.waitUntil(cache.put(cacheKey, response.clone()));
        } else {
          await cache.put(cacheKey, response.clone());
        }

        return response;
      } catch (err) {
        return new Response(JSON.stringify({ error: err.message }), {
          status: 500,
          headers: { "Content-Type": "application/json; charset=UTF-8", "Access-Control-Allow-Origin": "*" }
        });
      }
    }

    // 6. Xử lý API cập nhật thông tin smart-link (/api/update/:slug) - Tự động xóa Edge Cache cũ
    if (request.method === "POST" && pathname.startsWith("/api/update/")) {
      if (!isAuthenticated) {
        return new Response(JSON.stringify({ success: false, error: "Unauthorized" }), {
          status: 401,
          headers: { "Content-Type": "application/json; charset=UTF-8", "Access-Control-Allow-Origin": "*" }
        });
      }

      const slug = decodeURIComponent(pathname.split("/").pop());
      try {
        const formData = await request.formData();

        const title = formData.get("title");
        const url_spotify = formData.get("url_spotify");
        const url_apple_music_music = formData.get("url_apple_music_music");
        const url_amazon_music = formData.get("url_amazon_music");
        const url_itune = formData.get("url_itune");
        const url_tidal = formData.get("url_tidal");
        const url_deezer = formData.get("url_deezer");
        const url_youtube = formData.get("url_youtube");
        const url_youtube_music = formData.get("url_youtube_music");

        const coverImage = formData.get("cover_image");
        let updateQuery = "";
        let bindParams = [];

        if (coverImage && typeof coverImage === "object" && coverImage.size > 0) {
          const safeName = coverImage.name.replace(/[^a-zA-Z0-9_.-]/g, '_');
          const fileName = `covers/${Date.now()}-${safeName}`;

          const arrayBuffer = await coverImage.arrayBuffer();
          await env.MY_BUCKET.put(fileName, arrayBuffer, {
            httpMetadata: {
              contentType: coverImage.type,
              cacheControl: "public, max-age=31536000, immutable"
            }
          });

          const r2PublicDomain = "https://pub-3e105cf90fc140c484fbb8ece9b4271b.r2.dev";
          const cover_url = `${r2PublicDomain}/${fileName}`;

          updateQuery = `
            UPDATE landing_page SET 
              title = ?, cover_url = ?, 
              url_spotify = ?, url_apple_music_music = ?, url_amazon_music = ?, 
              url_itune = ?, url_tidal = ?, url_deezer = ?, url_youtube = ?, 
              url_youtube_music = ?
            WHERE url_release = ?
          `;
          bindParams = [
            title, cover_url,
            url_spotify, url_apple_music_music, url_amazon_music,
            url_itune, url_tidal, url_deezer, url_youtube,
            url_youtube_music,
            slug
          ];
        } else {
          updateQuery = `
            UPDATE landing_page SET 
              title = ?, 
              url_spotify = ?, url_apple_music_music = ?, url_amazon_music = ?, 
              url_itune = ?, url_tidal = ?, url_deezer = ?, url_youtube = ?, 
              url_youtube_music = ?
            WHERE url_release = ?
          `;
          bindParams = [
            title,
            url_spotify, url_apple_music_music, url_amazon_music,
            url_itune, url_tidal, url_deezer, url_youtube,
            url_youtube_music,
            slug
          ];
        }

        await env.DB.prepare(updateQuery).bind(...bindParams).run();

        // Xóa ngay lập tức bản cache API và cache HTML landing page của bài hát này trên Cloudflare Edge
        const releaseCacheUrl = new URL(`/api/release/${encodeURIComponent(slug)}`, request.url).toString();
        const pageCacheUrl = `${url.origin}/${encodeURIComponent(slug)}`;
        await Promise.all([
          cache.delete(new Request(releaseCacheUrl)),
          cache.delete(new Request(pageCacheUrl))
        ]);

        return new Response(JSON.stringify({ success: true, url_release: slug }), {
          headers: { "Content-Type": "application/json; charset=UTF-8", "Access-Control-Allow-Origin": "*" }
        });
      } catch (error) {
        return new Response(JSON.stringify({ success: false, error: error.message }), {
          status: 500,
          headers: { "Content-Type": "application/json; charset=UTF-8", "Access-Control-Allow-Origin": "*" }
        });
      }
    }

    // 6.5. Xử lý API xóa smart-link (/api/delete/:slug) - Xóa record D1, xóa ảnh bìa R2 và xóa Edge Cache
    if ((request.method === "DELETE" || request.method === "POST") && pathname.startsWith("/api/delete/")) {
      if (!isAuthenticated) {
        return new Response(JSON.stringify({ success: false, error: "Unauthorized" }), {
          status: 401,
          headers: { "Content-Type": "application/json; charset=UTF-8", "Access-Control-Allow-Origin": "*" }
        });
      }

      const slug = decodeURIComponent(pathname.split("/").pop());
      try {
        const record = await env.DB.prepare(
          "SELECT cover_url FROM landing_page WHERE url_release = ?"
        ).bind(slug).first();

        if (!record) {
          return new Response(JSON.stringify({ success: false, error: "Not found" }), {
            status: 404,
            headers: { "Content-Type": "application/json; charset=UTF-8", "Access-Control-Allow-Origin": "*" }
          });
        }

        // Xóa ảnh bìa trên R2 nếu thuộc bucket của hệ thống
        if (record.cover_url && record.cover_url.includes(".r2.dev/")) {
          const r2Key = record.cover_url.split(".r2.dev/")[1];
          if (r2Key) {
            await env.MY_BUCKET.delete(r2Key).catch(() => {});
          }
        }

        // Xóa toàn bộ dòng dữ liệu (link bài hát & các link nền tảng) trong D1
        await env.DB.prepare("DELETE FROM landing_page WHERE url_release = ?").bind(slug).run();

        // Xóa cache API và cache HTML landing page trên Cloudflare Edge
        const releaseCacheUrl = new URL(`/api/release/${encodeURIComponent(slug)}`, request.url).toString();
        const pageCacheUrl = `${url.origin}/${encodeURIComponent(slug)}`;
        await Promise.all([
          cache.delete(new Request(releaseCacheUrl)),
          cache.delete(new Request(pageCacheUrl))
        ]);

        return new Response(JSON.stringify({ success: true, url_release: slug }), {
          headers: { "Content-Type": "application/json; charset=UTF-8", "Access-Control-Allow-Origin": "*" }
        });
      } catch (error) {
        return new Response(JSON.stringify({ success: false, error: error.message }), {
          status: 500,
          headers: { "Content-Type": "application/json; charset=UTF-8", "Access-Control-Allow-Origin": "*" }
        });
      }
    }

    // 7. Định tuyến file tĩnh từ GitHub repository (Kèm SSR Meta Open Graph cho trang /:slug)
    let releaseSlug = null;

    if (pathname === "/" || pathname === "" || pathname === "/dashboard" || pathname === "/dashboard/") {
      pathname = "/dashboard/index.html";
    } else {
      const pathSegments = pathname.split("/").filter(Boolean);
      if (
        pathSegments.length === 1 &&
        pathSegments[0] !== "create" &&
        pathSegments[0] !== "update" &&
        pathSegments[0] !== "dashboard" &&
        pathSegments[0] !== "signin" &&
        !pathSegments[0].includes(".")
      ) {
        releaseSlug = decodeURIComponent(pathSegments[0]);
        pathname = "/index.html";
      }
    }

    if (pathname === "/create" || pathname === "/create/") {
      pathname = "/create/index.html";
    }

    if (pathname === "/update" || pathname === "/update/") {
      pathname = "/update/index.html";
    }

    if (pathname === "/signin" || pathname === "/signin/") {
      pathname = "/signin/index.html";
    }

    if (!pathname.startsWith("/")) {
      pathname = "/" + pathname;
    }

    // Xử lý riêng cho Landing Page /:slug -> Inject trực tiếp Title (có dấu "-") và ảnh R2 từ D1 vào HTML
    if (releaseSlug && request.method === "GET") {
      const pageCacheKey = new Request(`${url.origin}/${encodeURIComponent(releaseSlug)}`);
      const cachedPage = await cache.match(pageCacheKey);
      if (cachedPage) {
        return cachedPage;
      }

      const githubRawUrl = `https://raw.githubusercontent.com/undersouthern/listen/main/index.html?v=${Date.now()}`;

      // Chạy song song việc tải index.html và truy vấn D1 để tối ưu tốc độ phản hồi
      const [htmlResponse, record] = await Promise.all([
        fetch(githubRawUrl, {
          headers: { "User-Agent": "Cloudflare-Worker" },
          cf: { cacheTtl: 0, cacheEverything: false }
        }),
        env.DB.prepare(
          "SELECT title, cover_url FROM landing_page WHERE url_release = ? LIMIT 1"
        ).bind(releaseSlug).first().catch(() => null)
      ]);

      if (!htmlResponse.ok) {
        return new Response(`File not found: /index.html`, {
          status: 404,
          headers: { "Content-Type": "text/plain; charset=UTF-8" }
        });
      }

      const pageHeaders = new Headers({
        "Content-Type": "text/html; charset=UTF-8",
        "Access-Control-Allow-Origin": "*",
        "Cache-Control": record ? "public, max-age=300, s-maxage=3600" : "no-store"
      });

      if (!record) {
        return new Response(htmlResponse.body, { status: 200, headers: pageHeaders });
      }

      const trackTitle = (record.title || "").trim();
      const coverUrl = (record.cover_url || "").trim();
      const canonicalUrl = `${url.origin}/${encodeURIComponent(releaseSlug)}`;

      const rewritten = new HTMLRewriter()
        .on("title", {
          element(el) {
            if (trackTitle) el.setInnerContent(`${trackTitle} - UNDERSOUTHERN`);
          }
        })
        .on('meta[property="og:url"]', {
          element(el) {
            el.setAttribute("content", canonicalUrl);
          }
        })
        .on('meta[property="og:title"]', {
          element(el) {
            if (trackTitle) el.setAttribute("content", trackTitle);
          }
        })
        .on('meta[name="twitter:title"]', {
          element(el) {
            if (trackTitle) el.setAttribute("content", trackTitle);
          }
        })
        .on('meta[property="og:image"]', {
          element(el) {
            if (coverUrl) el.setAttribute("content", coverUrl);
          }
        })
        .on('meta[name="twitter:image"]', {
          element(el) {
            if (coverUrl) el.setAttribute("content", coverUrl);
          }
        })
        .on('link[rel="icon"]', {
          element(el) {
            if (coverUrl) {
              el.setAttribute("href", coverUrl);
              el.setAttribute("type", "image/jpeg");
            }
          }
        })
        .on('link[rel="apple-touch-icon"]', {
          element(el) {
            if (coverUrl) el.setAttribute("href", coverUrl);
          }
        })
        .transform(new Response(htmlResponse.body, { status: 200, headers: pageHeaders }));

      const finalHtml = await rewritten.text();
      const finalResponse = new Response(finalHtml, { status: 200, headers: pageHeaders });

      if (ctx && ctx.waitUntil) {
        ctx.waitUntil(cache.put(pageCacheKey, finalResponse.clone()));
      } else {
        await cache.put(pageCacheKey, finalResponse.clone());
      }

      return finalResponse;
    }

    // Các file tĩnh khác (/dashboard, /create, /update, /signin, css, js, assets...)
    const githubRawUrl = `https://raw.githubusercontent.com/undersouthern/listen/main${pathname}?v=${Date.now()}`;

    const response = await fetch(githubRawUrl, {
      headers: { "User-Agent": "Cloudflare-Worker" },
      cf: {
        cacheTtl: 0,
        cacheEverything: false
      }
    });

    if (!response.ok) {
      return new Response(`File not found: ${pathname}`, {
        status: 404,
        headers: { "Content-Type": "text/plain; charset=UTF-8" }
      });
    }

    const headers = new Headers();
    headers.set("Access-Control-Allow-Origin", "*");
    headers.set("Cache-Control", "public, max-age=300, s-maxage=3600");

    if (pathname.endsWith(".html")) {
      headers.set("Content-Type", "text/html; charset=UTF-8");
    } else if (pathname.endsWith(".css")) {
      headers.set("Content-Type", "text/css; charset=UTF-8");
    } else if (pathname.endsWith(".js")) {
      headers.set("Content-Type", "application/javascript; charset=UTF-8");
    } else if (pathname.endsWith(".png")) {
      headers.set("Content-Type", "image/png");
    } else if (pathname.endsWith(".jpg") || pathname.endsWith(".jpeg")) {
      headers.set("Content-Type", "image/jpeg");
    } else if (pathname.endsWith(".svg")) {
      headers.set("Content-Type", "image/svg+xml");
    } else if (pathname.endsWith(".json")) {
      headers.set("Content-Type", "application/json; charset=UTF-8");
    } else {
      const originType = response.headers.get("Content-Type");
      if (originType) headers.set("Content-Type", originType);
    }

    return new Response(response.body, { status: 200, headers: headers });
  },
};

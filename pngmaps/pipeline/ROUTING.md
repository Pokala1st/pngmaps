# Free routing for PNG (self-hosted OSRM)

The app ships pointed at the public OSRM demo server so you can test. It is not for real users
(rate limits, no uptime promise). To run your own routing for free:

1. Get a free always-on machine (for example Oracle Cloud "Always Free" VM, or any PC/server you own).
   PNG is small, so 2 GB RAM is enough. Check the provider's current free limits first.
2. Install Docker, then in an empty folder:

```bash
curl -L -o png.osm.pbf https://download.geofabrik.de/australia-oceania/papua-new-guinea-latest.osm.pbf
docker run -t -v "$PWD:/data" ghcr.io/project-osrm/osrm-backend osrm-extract -p /opt/car.lua /data/png.osm.pbf
docker run -t -v "$PWD:/data" ghcr.io/project-osrm/osrm-backend osrm-partition /data/png.osrm
docker run -t -v "$PWD:/data" ghcr.io/project-osrm/osrm-backend osrm-customize /data/png.osrm
docker run -d -p 5000:5000 -v "$PWD:/data" ghcr.io/project-osrm/osrm-backend osrm-routed --algorithm mld /data/png.osrm
```

3. Put it behind HTTPS (a free Cloudflare Tunnel or Caddy works), then set in `config.js`:
   `routingUrl: 'https://your-server.example/route/v1/driving'`

Walking and boat routes need extra OSRM profiles (`foot.lua`) on separate ports. Not done in v1.
Re-run the three prepare steps monthly to pick up new OpenStreetMap edits.

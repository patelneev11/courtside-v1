import "leaflet/dist/leaflet.css";
import { useEffect, useRef, useState } from "react";
import type { Map as LeafletMap } from "leaflet";

type Location = { slug: string; name: string; latitude: number; longitude: number };

export function PublicCourtsMap({ locations }: { locations: readonly Location[] }) {
  const container = useRef<HTMLDivElement>(null);
  const [map, setMap] = useState<{ view: LeafletMap; leaflet: typeof import("leaflet") }>();
  const [unavailable, setUnavailable] = useState(false);

  useEffect(() => {
    let active = true;
    let view: LeafletMap | undefined;
    void import("leaflet").then((leaflet) => {
      if (!active || !container.current) return;
      const animate = !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
      view = leaflet.map(container.current, {
        scrollWheelZoom: false, zoomAnimation: animate, fadeAnimation: animate, markerZoomAnimation: animate,
      }).setView([41.83, -87.65], 11);
      leaflet.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
        maxZoom: 19,
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
      }).addTo(view);
      setMap({ view, leaflet });
    }).catch(() => { if (active) setUnavailable(true); });
    return () => {
      active = false;
      view?.remove();
    };
  }, []);

  useEffect(() => {
    if (!map) return;
    const { view, leaflet } = map;
    const pins = leaflet.featureGroup().addTo(view);
    const icon = leaflet.divIcon({ className: "cs-court-pin", iconSize: [22, 22] });
    for (const { slug, name, latitude, longitude } of locations) {
      const link = document.createElement("a");
      link.href = `https://www.chicagoparkdistrict.com/parks-facilities/${slug}`;
      link.textContent = name;
      const marker = leaflet.marker([latitude, longitude], { icon, title: name }).bindPopup(link).addTo(pins);
      const pin = marker.getElement();
      let keyboardOpened = false;
      pin?.setAttribute("aria-label", name);
      pin?.addEventListener("keydown", (event) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        event.stopPropagation();
        keyboardOpened = true;
        marker.openPopup();
      });
      const closeOnEscape = (event: KeyboardEvent) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        marker.closePopup();
      };
      marker.on("popupopen", ({ popup }) => {
        popup.getElement()?.addEventListener("keydown", closeOnEscape);
        if (keyboardOpened) link.focus({ preventScroll: true });
      });
      marker.on("popupclose", ({ popup }) => {
        popup.getElement()?.removeEventListener("keydown", closeOnEscape);
        if (keyboardOpened && pin?.isConnected) pin.focus({ preventScroll: true });
        keyboardOpened = false;
      });
    }
    if (locations.length) view.fitBounds(pins.getBounds(), { padding: [24, 24], maxZoom: 15, animate: false });
    return () => { pins.remove(); };
  }, [locations, map]);

  return <div className="cs-court-map-frame">
    <div ref={container} className="cs-court-map" role="region" aria-label="Map of Chicago public tennis courts" hidden={unavailable} />
    {unavailable && <p>Map unavailable. Use the court directory below.</p>}
  </div>;
}

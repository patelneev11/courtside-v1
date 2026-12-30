import "leaflet/dist/leaflet.css";
import { useEffect, useRef, useState } from "react";
import type { Map as LeafletMap, TileLayer } from "leaflet";

type Location = { slug: string; name: string; latitude: number; longitude: number; sourceUrl?: string };

export function PublicCourtsMap({ locations, onUnavailable }: { locations: readonly Location[]; onUnavailable: () => void }) {
  const container = useRef<HTMLDivElement>(null);
  const [map, setMap] = useState<{ view: LeafletMap; leaflet: typeof import("leaflet") }>();
  useEffect(() => {
    let active = true;
    let view: LeafletMap | undefined;
    let tiles: TileLayer | undefined;
    const unavailable = () => { if (active) onUnavailable(); };
    void import("leaflet").then((leaflet) => {
      if (!active || !container.current) return;
      const animate = !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
      view = leaflet.map(container.current, {
        scrollWheelZoom: false, zoomAnimation: animate, fadeAnimation: animate, markerZoomAnimation: animate,
      }).setView([41.83, -87.65], 11);
      tiles = leaflet.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
        maxZoom: 19,
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
      }).on("tileerror", unavailable).addTo(view);
      setMap({ view, leaflet });
    }).catch(unavailable);
    return () => {
      active = false;
      tiles?.off("tileerror", unavailable);
      view?.remove();
    };
  }, [onUnavailable]);

  useEffect(() => {
    if (!map) return;
    const { view, leaflet } = map;
    const pins = leaflet.featureGroup().addTo(view);
    const icon = leaflet.divIcon({ className: "cs-court-pin", iconSize: [44, 44] });
    for (const { slug, name, latitude, longitude, sourceUrl } of locations) {
      const link = document.createElement("a");
      link.href = sourceUrl ?? `https://www.chicagoparkdistrict.com/parks-facilities/${encodeURIComponent(slug)}`;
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
    <div ref={container} className="cs-court-map" role="region" aria-label="Map of Chicago public tennis courts" />
  </div>;
}

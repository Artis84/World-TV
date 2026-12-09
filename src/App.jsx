import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { geoNaturalEarth1, geoPath } from 'd3-geo'
import { feature } from 'topojson-client'
import world from 'world-atlas/countries-110m.json'
import isoCountries from 'i18n-iso-countries'
import en from 'i18n-iso-countries/langs/en.json'
import countryInfoData from './data/country-info.json'
import Hls from 'hls.js'
import {
  ChevronLeft, ChevronRight, Globe2, LoaderCircle, MonitorPlay, UsersRound,
  Search, Upload, X, Play, Pause,
  Volume2, VolumeX, Maximize, RotateCcw
} from 'lucide-react'
import './App.css'

const countryFeatures = feature(world, world.objects.countries).features
const PLAYLIST_URL = 'https://raw.githubusercontent.com/Free-TV/IPTV/master/playlist.m3u8'
isoCountries.registerLocale(en)

function parseAttributes(line) {
  const attrs = {}
  for (const match of line.matchAll(/([a-zA-Z0-9-]+)="([^"]*)"/g)) attrs[match[1].toLowerCase()] = match[2]
  return attrs
}

function parseM3U(text) {
  const channels = []
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/)
  let meta = null
  for (const raw of lines) {
    const line = raw.trim()
    if (!line) continue
    if (line.startsWith('#EXTINF')) {
      meta = parseAttributes(line)
      const name = line.substring(line.lastIndexOf(',') + 1).trim()
      meta.name = meta['tvg-name'] || name || ''
    } else if (!line.startsWith('#') && meta) {
      channels.push({
        id: crypto.randomUUID(),
        name: meta.name || 'Unknown',
        logo: meta['tvg-logo'] || '',
        group: meta['group-title'] || '',
        tvgId: meta['tvg-id'] || '',
        countryCode: (meta['tvg-country'] || '').slice(0, 2).toUpperCase(),
        language: meta['tvg-language'] || '',
        streamUrl: line,
        category: '',
        region: '',
        approvalStatus: 'approved',
        originalM3u: meta,
      })
      meta = null
    }
  }
  return channels
}

const countryCodeNames = {
  AF: 'Afghanistan', AL: 'Albania', DZ: 'Algeria', AR: 'Argentina', AU: 'Australia', AT: 'Austria',
  BD: 'Bangladesh', BE: 'Belgium', BO: 'Bolivia', BA: 'Bosnia and Herzegovina', BR: 'Brazil',
  BG: 'Bulgaria', KH: 'Cambodia', CM: 'Cameroon', CA: 'Canada', CL: 'Chile', CN: 'China',
  CO: 'Colombia', HR: 'Croatia', CZ: 'Czech Republic', DK: 'Denmark', EG: 'Egypt', ET: 'Ethiopia',
  FI: 'Finland', FR: 'France', DE: 'Germany', GH: 'Ghana', GR: 'Greece', HK: 'Hong Kong',
  HU: 'Hungary', IN: 'India', ID: 'Indonesia', IR: 'Iran', IQ: 'Iraq', IE: 'Ireland',
  IL: 'Israel', IT: 'Italy', JP: 'Japan', KE: 'Kenya', KR: 'South Korea', KW: 'Kuwait',
  MY: 'Malaysia', MX: 'Mexico', MA: 'Morocco', NL: 'Netherlands', NZ: 'New Zealand',
  NG: 'Nigeria', NO: 'Norway', PK: 'Pakistan', PH: 'Philippines', PL: 'Poland', PT: 'Portugal',
  QA: 'Qatar', RO: 'Romania', RU: 'Russia', SA: 'Saudi Arabia', RS: 'Serbia', SG: 'Singapore',
  SK: 'Slovakia', ZA: 'South Africa', ES: 'Spain', SE: 'Sweden', CH: 'Switzerland', TW: 'Taiwan',
  TH: 'Thailand', TN: 'Tunisia', TR: 'Türkiye', UA: 'Ukraine', AE: 'United Arab Emirates',
  GB: 'United Kingdom', US: 'United States', UY: 'Uruguay', VE: 'Venezuela', VN: 'Vietnam'
}

function getCountryName(featureItem) {
  const code = getCountryCode(featureItem)
  return (code && isoCountries.getName(code, 'en')) || featureItem.properties?.name || 'Unknown'
}

function getCountryCode(featureItem) {
  return isoCountries.numericToAlpha2(String(featureItem.id).padStart(3, '0')) || ''
}

function flagFromCode(code) {
  if (!code || code.length !== 2) return '◌'
  return String.fromCodePoint(...[...code.toUpperCase()].map(c => 127397 + c.charCodeAt()))
}

function Modal({ title, children, onClose, wide = false }) {
  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className={`modal ${wide ? 'modal-wide' : ''}`} onMouseDown={e => e.stopPropagation()}>
        <div className="modal-head">
          <h2>{title}</h2>
          <button className="icon-btn" onClick={onClose} aria-label="Close"><X size={18} /></button>
        </div>
        {children}
      </div>
    </div>
  )
}

function ChannelLogo({ src, size }) {
  const [failedSrc, setFailedSrc] = useState('')
  if (src && src !== failedSrc) return <img src={src} onError={() => setFailedSrc(src)} />
  return <MonitorPlay size={size} />
}

function getOfficialWebsiteUrl(channel) {
  const website = channel.officialWebsite || channel.website
  if (typeof website !== 'string' || !website.trim()) return null
  const value = website.trim()
  try {
    const url = new URL(/^[a-z][a-z\d+.-]*:/i.test(value) ? value : `https://${value}`)
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null
  } catch {
    return null
  }
}

function VideoPlayer({ channel, onClose, onRetry, onStatusChange }) {
  const videoRef = useRef(null)
  const playerRef = useRef(null)
  const hlsRef = useRef(null)
  const controlsTimerRef = useRef(null)
  const videoClickTimerRef = useRef(null)
  const dragRef = useRef(null)
  const [error, setError] = useState('')
  const [playbackNotice, setPlaybackNotice] = useState('')
  const [isLoading, setIsLoading] = useState(true)
  const [subtitleTracks, setSubtitleTracks] = useState([])
  const [selectedSubtitleTrack, setSelectedSubtitleTrack] = useState('off')
  const [playing, setPlaying] = useState(false)
  const [muted, setMuted] = useState(false)
  const [controlsVisible, setControlsVisible] = useState(false)
  const [isFullscreen, setIsFullscreen] = useState(false)
  const [playerOffset, setPlayerOffset] = useState({ x: 0, y: 0 })

  useEffect(() => {
    const video = videoRef.current
    if (!channel?.streamUrl || !video) { setError('No stream URL is available'); return }
    setError('')
    setPlaybackNotice('')
    video.muted = false
    const startPlayback = () => {
      video.play().then(() => setPlaybackNotice('')).catch(playError => {
        setIsLoading(false)
        if (playError.name === 'NotAllowedError') setPlaybackNotice('Press play to start playback')
        else setError('Playback could not be started')
      })
    }
    const url = channel.streamUrl
    if (url.includes('.m3u8') && Hls.isSupported()) {
      const hls = new Hls()
      hlsRef.current = hls
      hls.on(Hls.Events.SUBTITLE_TRACKS_UPDATED, (_, data) => {
        setSubtitleTracks(data.subtitleTracks.map((track, index) => ({
          value: `hls:${index}`,
          label: track.name || track.lang || `Subtitle ${index + 1}`,
        })))
        setSelectedSubtitleTrack(hls.subtitleTrack < 0 ? 'off' : `hls:${hls.subtitleTrack}`)
      })
      hls.on(Hls.Events.SUBTITLE_TRACK_SWITCH, (_, data) => {
        setSelectedSubtitleTrack(data.id < 0 ? 'off' : `hls:${data.id}`)
      })
      hls.on(Hls.Events.SUBTITLE_TRACKS_CLEARED, () => {
        setSubtitleTracks([])
        setSelectedSubtitleTrack('off')
      })
      hls.loadSource(url)
      hls.attachMedia(video)
      hls.on(Hls.Events.MANIFEST_PARSED, startPlayback)
      hls.on(Hls.Events.ERROR, (_, data) => {
        if (data.fatal) {
          setIsLoading(false)
          setError('This stream is currently unavailable')
          onStatusChange(channel.id, 'offline')
        }
      })
    } else {
      video.src = url
      startPlayback()
    }
    return () => {
      hlsRef.current?.destroy()
      hlsRef.current = null
      window.clearTimeout(controlsTimerRef.current)
      window.clearTimeout(videoClickTimerRef.current)
    }
  }, [channel, onStatusChange])

  useEffect(() => {
    const video = videoRef.current
    if (!video || hlsRef.current) return
    const syncNativeSubtitleTracks = () => {
      const tracks = Array.from(video.textTracks)
      const availableTracks = tracks
        .map((track, index) => ({ track, index }))
        .filter(({ track }) => track.kind === 'subtitles' || track.kind === 'captions')
        .map(({ track, index }) => ({
          value: `native:${index}`,
          label: track.label || track.language || `Subtitle ${index + 1}`,
        }))
      const selectedIndex = tracks.findIndex(track =>
        (track.kind === 'subtitles' || track.kind === 'captions') && track.mode === 'showing'
      )
      setSubtitleTracks(availableTracks)
      setSelectedSubtitleTrack(selectedIndex < 0 ? 'off' : `native:${selectedIndex}`)
    }
    const textTracks = video.textTracks
    textTracks.addEventListener('addtrack', syncNativeSubtitleTracks)
    textTracks.addEventListener('removetrack', syncNativeSubtitleTracks)
    textTracks.addEventListener('change', syncNativeSubtitleTracks)
    video.addEventListener('loadedmetadata', syncNativeSubtitleTracks)
    const frame = window.requestAnimationFrame(syncNativeSubtitleTracks)
    return () => {
      window.cancelAnimationFrame(frame)
      textTracks.removeEventListener('addtrack', syncNativeSubtitleTracks)
      textTracks.removeEventListener('removetrack', syncNativeSubtitleTracks)
      textTracks.removeEventListener('change', syncNativeSubtitleTracks)
      video.removeEventListener('loadedmetadata', syncNativeSubtitleTracks)
    }
  }, [channel])

  useEffect(() => {
    const handleFullscreenChange = () => {
      setIsFullscreen(document.fullscreenElement === playerRef.current)
    }
    document.addEventListener('fullscreenchange', handleFullscreenChange)
    return () => document.removeEventListener('fullscreenchange', handleFullscreenChange)
  }, [])

  const revealControls = () => {
    setControlsVisible(true)
    window.clearTimeout(controlsTimerRef.current)
    controlsTimerRef.current = window.setTimeout(() => setControlsVisible(false), 2200)
  }

  const startDragging = event => {
    if (event.button !== 0 || event.target.closest('button')) return
    event.preventDefault()
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      offsetX: playerOffset.x,
      offsetY: playerOffset.y,
    }
    event.currentTarget.setPointerCapture(event.pointerId)
  }

  const dragPlayer = event => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    setPlayerOffset({
      x: drag.offsetX + event.clientX - drag.startX,
      y: drag.offsetY + event.clientY - drag.startY,
    })
  }

  const stopDragging = event => {
    if (dragRef.current?.pointerId === event.pointerId) dragRef.current = null
  }

  const toggleFullscreen = useCallback(async () => {
    const player = playerRef.current
    if (!player) return
    try {
      if (document.fullscreenElement === player) await document.exitFullscreen()
      else await player.requestFullscreen()
    } catch {
      setPlaybackNotice('Fullscreen could not be changed')
    }
  }, [])

  const toggle = useCallback(() => {
    if (!videoRef.current) return
    if (videoRef.current.paused) videoRef.current.play().then(() => setPlaybackNotice('')).catch(() => setError('Playback could not be started'))
    else videoRef.current.pause()
  }, [])

  const toggleMute = useCallback(() => {
    const video = videoRef.current
    if (!video) return
    video.muted = !video.muted
    setMuted(video.muted)
  }, [])

  const handleVideoClick = useCallback(() => {
    window.clearTimeout(videoClickTimerRef.current)
    videoClickTimerRef.current = window.setTimeout(() => {
      toggle()
      videoClickTimerRef.current = null
    }, 220)
  }, [toggle])

  const handleVideoDoubleClick = useCallback(() => {
    window.clearTimeout(videoClickTimerRef.current)
    videoClickTimerRef.current = null
    toggleFullscreen()
  }, [toggleFullscreen])

  const changeSubtitleTrack = event => {
    const value = event.target.value
    setSelectedSubtitleTrack(value)
    if (value === 'off') {
      if (hlsRef.current) hlsRef.current.subtitleTrack = -1
      else if (videoRef.current) {
        Array.from(videoRef.current.textTracks).forEach(track => { track.mode = 'disabled' })
      }
      return
    }

    const [source, trackIndex] = value.split(':')
    if (source === 'hls' && hlsRef.current) hlsRef.current.subtitleTrack = Number(trackIndex)
    else if (source === 'native' && videoRef.current) {
      Array.from(videoRef.current.textTracks).forEach((track, index) => {
        track.mode = index === Number(trackIndex) ? 'showing' : 'disabled'
      })
    }
  }

  useEffect(() => {
    const handleKeyDown = event => {
      if (event.repeat || event.defaultPrevented) return
      if (event.target instanceof Element && event.target.closest('input, textarea, select, button, [contenteditable="true"]')) return

      if (event.code === 'Space' || event.key === ' ') {
        event.preventDefault()
        toggle()
      } else if (event.key.toLowerCase() === 'm') {
        event.preventDefault()
        toggleMute()
      } else if (event.key.toLowerCase() === 'f') {
        event.preventDefault()
        toggleFullscreen()
      }
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [toggle, toggleFullscreen, toggleMute])

  return (
    <div className="player" ref={playerRef} style={{
      '--player-offset-x': `${playerOffset.x}px`,
      '--player-offset-y': `${playerOffset.y}px`,
    }}>
      <div className="player-head"
        onPointerDown={startDragging} onPointerMove={dragPlayer}
        onPointerUp={stopDragging} onPointerCancel={stopDragging}>
        <div className="now-playing">
          <div className="now-playing-logo"><ChannelLogo src={channel.logo} size={15} /></div>
          <div><span>NOW SELECTED</span><strong>{channel.name}</strong></div>
        </div>
        <button className="icon-btn player-close" onClick={onClose} aria-label="Close player"><X size={18} /></button>
      </div>
      <div className={`video-shell ${controlsVisible ? '' : 'controls-hidden'}`}
        onPointerMove={revealControls} onPointerDown={event => {
          if (event.button === 1) {
            event.preventDefault()
            toggleMute()
          }
          revealControls()
        }}
        onAuxClick={event => { if (event.button === 1) event.preventDefault() }}
        onPointerLeave={() => setControlsVisible(false)} onFocusCapture={revealControls}>
        <video ref={videoRef} playsInline muted={muted} autoPlay onClick={handleVideoClick} onDoubleClick={handleVideoDoubleClick} onPlay={() => {
          setPlaying(true)
          onStatusChange(channel.id, 'available')
        }} onPlaying={() => setIsLoading(false)} onWaiting={() => setIsLoading(true)}
        onPause={() => setPlaying(false)} onError={() => {
          setIsLoading(false)
          setError('This stream is currently unavailable')
          onStatusChange(channel.id, 'offline')
        }} />
        {error && <div className="video-state"><RotateCcw size={22} /><strong>Stream unavailable</strong><span>{error}</span><button className="player-retry" onClick={onRetry}><RotateCcw size={14} />Retry stream</button></div>}
        {playbackNotice && !error && <div className="playback-notice">{playbackNotice}</div>}
        {isLoading && !error && !playbackNotice && <div className="player-loading-overlay" role="status" aria-label="Loading stream"><LoaderCircle size={28} /></div>}
        {!error && !isLoading && !playing && <button className="player-control big-play" onClick={toggle} aria-label="Play"><Play size={22} fill="currentColor" /></button>}
        <div className="video-controls">
          <button className="player-control" onClick={toggle} aria-label={playing ? 'Pause' : 'Play'}>{playing ? <Pause size={21} /> : <Play size={21} fill="currentColor" />}</button>
          <button className="player-control control-spacer" aria-hidden="true"></button>
          {subtitleTracks.length > 0 && (
            <select className="subtitle-select" aria-label="Subtitle language" value={selectedSubtitleTrack} onChange={changeSubtitleTrack}>
              <option value="off">Subtitles off</option>
              {subtitleTracks.map(track => <option key={track.value} value={track.value}>{track.label}</option>)}
            </select>
          )}
          <button className="player-control animated-control" aria-label={muted ? 'Unmute' : 'Mute'} onClick={toggleMute}>{muted ? <VolumeX size={21} /> : <Volume2 size={21} />}</button>
          <button className="player-control animated-control" aria-label={isFullscreen ? 'Exit fullscreen' : 'Fullscreen'} onClick={toggleFullscreen}><Maximize size={21} /></button>
        </div>
      </div>
    </div>
  )
}

export default function App() {
  const [selectedCountry, setSelectedCountry] = useState(null)
  const [hoveredCountry, setHoveredCountry] = useState(null)
  const [hoverPosition, setHoverPosition] = useState({ x: 0, y: 0 })
  const countryTooltipRef = useRef(null)
  const [isLoadingChannels, setIsLoadingChannels] = useState(true)
  const [collapsed, setCollapsed] = useState(false)
  const [query, setQuery] = useState('')
  const [mapZoom, setMapZoom] = useState(1)
  const [mapOffset, setMapOffset] = useState({ x: 0, y: 0 })
  const panRef = useRef(null)
  const [channels, setChannels] = useState([])
  const [selectedChannel, setSelectedChannel] = useState(null)
  const [playerRetryCount, setPlayerRetryCount] = useState(0)
  const [modal, setModal] = useState(null)
  const [submissions, setSubmissions] = useState([])
  const [importStats, setImportStats] = useState(null)
  const fileRef = useRef(null)

  useEffect(() => {
    const saved = localStorage.getItem('worldtv-channels')
    if (saved) setChannels(JSON.parse(saved))
    const savedSubs = localStorage.getItem('worldtv-submissions')
    if (savedSubs) setSubmissions(JSON.parse(savedSubs))

    fetch(PLAYLIST_URL, { cache: 'no-cache' })
      .then(response => {
        if (!response.ok) throw new Error('Playlist could not be loaded')
        return response.text()
      })
      .then(text => {
        const imported = parseM3U(text)
        localStorage.setItem('worldtv-original-m3u', text)
        setChannels(current => {
          const manual = current.filter(channel => !channel.originalM3u)
          const seen = new Set()
          const uniqueImported = imported.filter(channel => {
            const key = channel.tvgId ? `id:${channel.tvgId}` : `url:${channel.streamUrl}`
            if (seen.has(key)) return false
            seen.add(key)
            return true
          })
          const merged = [...manual, ...uniqueImported]
          localStorage.setItem('worldtv-channels', JSON.stringify(merged))
          return merged
        })
      })
      .catch(() => { })
      .finally(() => setIsLoadingChannels(false))
  }, [])

  const width = 1000, height = 600
  const projection = useMemo(() => geoNaturalEarth1().fitExtent([[12, 28], [988, 572]], { type: 'FeatureCollection', features: countryFeatures }), [])
  const path = useMemo(() => geoPath(projection), [projection])

  const countryName = selectedCountry?.properties?.name
  const countryCode = selectedCountry ? getCountryCode(selectedCountry) : ''
  const countryInfo = countryCode ? countryInfoData.countries[countryCode] : null

  const countryChannels = useMemo(() => channels.filter(c => {
    if (!selectedCountry) return false
    return c.countryCode?.toUpperCase() === countryCode
  }), [channels, selectedCountry, countryCode])

  const visibleChannels = countryChannels.filter(c =>
    c.name.toLowerCase().includes(query.toLowerCase())
  )

  function selectCountry(f) {
    setSelectedCountry(f)
    setCollapsed(false)
    setQuery('')
  }

  function updateCountryHover(event, f) {
    const bounds = event.currentTarget.closest('.map-stage').getBoundingClientRect()
    const position = {
      x: Math.max(8, Math.min(event.clientX - bounds.left + 12, bounds.width - 200)),
      y: Math.max(8, Math.min(event.clientY - bounds.top + 12, bounds.height - 40)),
    }
    if (hoveredCountry !== f) {
      setHoveredCountry(f)
      setHoverPosition(position)
    } else if (countryTooltipRef.current) {
      countryTooltipRef.current.style.left = `${position.x}px`
      countryTooltipRef.current.style.top = `${position.y}px`
    }
  }

  function handleImport(file) {
    if (!file) return
    const reader = new FileReader()
    reader.onload = () => {
      const imported = parseM3U(String(reader.result))
      const existing = JSON.parse(localStorage.getItem('worldtv-channels') || '[]')
      const seen = new Set(existing.map(c => c.tvgId && c.tvgId !== '' ? `id:${c.tvgId}` : `url:${c.streamUrl}`))
      const unique = []
      let duplicates = 0
      for (const channel of imported) {
        const key = channel.tvgId ? `id:${channel.tvgId}` : `url:${channel.streamUrl}`
        if (seen.has(key)) duplicates++
        else { seen.add(key); unique.push(channel) }
      }
      const merged = [...existing, ...unique]
      localStorage.setItem('worldtv-channels', JSON.stringify(merged))
      localStorage.setItem('worldtv-original-m3u', String(reader.result))
      setChannels(merged)
      setImportStats({ total: imported.length, added: unique.length, duplicates })
      setModal('admin')
    }
    reader.readAsText(file)
  }

  const updateStreamStatus = useCallback((channelId, status) => {
    setChannels(current => {
      const updated = current.map(channel => channel.id === channelId
        ? { ...channel, streamStatus: status }
        : channel)
      localStorage.setItem('worldtv-channels', JSON.stringify(updated))
      return updated
    })
  }, [])

  return (
    <main className="app-shell">
      <section className="map-stage" onWheel={event => {
        if (event.target.closest('.directory, .player, .map-tools, .site-brand')) return
        setMapZoom(value => {
          const next = value + (event.deltaY < 0 ? 0.1 : -0.1)
          return Math.min(2.2, Math.max(0.8, Number(next.toFixed(1))))
        })
      }} onPointerDown={event => {
        if (event.target.closest('.directory, .player, .map-tools, .open-directory, .map-hint, .site-brand')) return
        if (event.button !== 0) return
        panRef.current = { x: event.clientX, y: event.clientY, offsetX: mapOffset.x, offsetY: mapOffset.y, dragged: false }
      }} onPointerMove={event => {
        if (!panRef.current) return
        const deltaX = event.clientX - panRef.current.x
        const deltaY = event.clientY - panRef.current.y
        if (!panRef.current.dragged && Math.hypot(deltaX, deltaY) < 4) return
        if (!panRef.current.dragged) {
          panRef.current.dragged = true
          event.currentTarget.setPointerCapture(event.pointerId)
        }
        setMapOffset({
          x: panRef.current.offsetX + deltaX,
          y: panRef.current.offsetY + deltaY,
        })
      }} onPointerUp={() => { panRef.current = null }} onPointerCancel={() => { panRef.current = null }}>
        <div className="site-brand">
          <img src="/favicon.svg" alt="" />
          <span>WORLD<span>TV</span></span>
        </div>
        <svg className="world-map" viewBox={`0 0 ${width} ${height}`} role="img" aria-label="Interactive world map"
          style={{ transform: `translate(${mapOffset.x}px, ${mapOffset.y}px) scale(${mapZoom})` }}>
          <g>
            {countryFeatures.map((f, i) => (
              <path
                key={`${f.id}-${i}`}
                d={path(f)}
                className={`country ${selectedCountry === f ? 'selected' : ''}`}
                onClick={() => selectCountry(f)}
                onPointerEnter={event => updateCountryHover(event, f)}
                onPointerMove={event => updateCountryHover(event, f)}
                onPointerLeave={() => setHoveredCountry(current => current === f ? null : current)}
              />
            ))}
          </g>
        </svg>

        {hoveredCountry && (
          <div className="country-hover-tooltip" ref={countryTooltipRef} style={{
            left: hoverPosition.x,
            top: hoverPosition.y,
          }}>
            {getCountryName(hoveredCountry)}
          </div>
        )}

        <div className="map-tools">
          <button className="icon-btn" aria-label="Zoom in" onClick={() => setMapZoom(value => Math.min(2.2, Number((value + 0.2).toFixed(1))))}>+</button>
          <button className="icon-btn" aria-label="Zoom out" onClick={() => setMapZoom(value => Math.max(0.8, Number((value - 0.2).toFixed(1))))}>−</button>
        </div>

        {!selectedCountry && (
          <div className="map-hint"><Globe2 size={16} /><span>Select a country to explore TV channels</span></div>
        )}

        {selectedCountry && collapsed && (
          <button className="icon-btn open-directory" onClick={() => setCollapsed(false)} aria-label="Open directory">
            <ChevronLeft size={16} />
          </button>
        )}

        {selectedCountry && (
          <aside className={`directory ${collapsed ? 'collapsed' : ''}`}>
            <div className="directory-head">
              <div className="country-heading">
                <span className="country-flag">{flagFromCode(getCountryCode(selectedCountry))}</span>
                <div>
                  <h1>{countryName}<span className="country-capital"> · {countryInfo?.capital || 'Capital unknown'}</span></h1>
                  <div className="country-details">
                    <span className="country-population">
                      {countryInfo?.population != null
                        ? <><UsersRound size={13} role="img" aria-label="Population" />{countryInfo.population.toLocaleString()} ({countryInfo.populationYear})</>
                        : 'Population unknown'}
                    </span>
                  </div>
                </div>
              </div>
              <button className="icon-btn collapse-btn" onClick={() => setCollapsed(true)} aria-label="Collapse directory"><ChevronRight size={18} /></button>
            </div>
            <div className="directory-meta">
              <span>{countryChannels.length} CHANNEL{countryChannels.length === 1 ? '' : 'S'}</span>
              <span>IN DATABASE</span>
            </div>
            <div className="search-wrap"><Search size={16} /><input value={query} onChange={e => setQuery(e.target.value)} placeholder="Search channels" /></div>
            <div className="channel-list" aria-busy={isLoadingChannels}>
              {isLoadingChannels && (
                <div className="channel-loading-overlay" role="status">
                  <LoaderCircle size={22} />
                  <span>Loading channels</span>
                </div>
              )}
              {visibleChannels.length === 0 && !isLoadingChannels ? (
                <div className="empty-state">
                  <div className="empty-icon"><MonitorPlay size={22} /></div>
                  <strong>No channels found</strong>
                  <span>{channels.length ? 'Try another filter or category.' : 'Import an M3U playlist or submit a channel.'}</span>
                </div>
              ) : visibleChannels.map(channel => {
                const websiteUrl = getOfficialWebsiteUrl(channel)
                return (
                  <div className="channel-entry" key={channel.id}>
                    <button className={`channel-card ${selectedChannel?.id === channel.id ? 'active' : ''}`}
                      onClick={() => {
                        setPlayerRetryCount(0)
                        setSelectedChannel(channel)
                      }}>
                      <div className="channel-logo"><ChannelLogo src={channel.logo} size={19} /></div>
                      <div className="channel-info"><strong>{channel.name}</strong></div>
                      {channel.streamStatus === 'offline' && <span className="offline-badge">Offline</span>}
                    </button>
                    {websiteUrl && <a className="channel-website" href={websiteUrl} target="_blank" rel="noopener noreferrer">Official website</a>}
                  </div>
                )
              })}
            </div>
          </aside>
        )}

        {selectedChannel && <VideoPlayer key={`${selectedChannel.id}-${playerRetryCount}`} channel={selectedChannel}
          onClose={() => setSelectedChannel(null)}
          onRetry={() => setPlayerRetryCount(current => current + 1)}
          onStatusChange={updateStreamStatus} />}
      </section>

      {modal === 'admin' && (
        <Modal title="Administration" onClose={() => setModal(null)} wide>
          <div className="admin-grid">
            <button className="import-card" onClick={() => fileRef.current?.click()}>
              <Upload size={22} /><div><strong>Import M3U playlist</strong><span>Upload a playlist file to update the database</span></div>
            </button>
            <input ref={fileRef} type="file" accept=".m3u,.m3u8,text/plain" hidden onChange={e => handleImport(e.target.files?.[0])} />
            <div className="admin-stat"><span>CHANNELS</span><strong>{channels.length}</strong></div>
            <div className="admin-stat"><span>PENDING</span><strong>{submissions.filter(s => s.status === 'pending').length}</strong></div>
          </div>
          {importStats && <div className="import-result"><strong>Import complete</strong><span>{importStats.total} read · {importStats.added} added · {importStats.duplicates} duplicates skipped</span></div>}
          <div className="review-section"><h3>Pending submissions</h3>
            {submissions.filter(s => s.status === 'pending').length === 0 ? <p>No submissions awaiting review.</p> :
              submissions.filter(s => s.status === 'pending').map(s => (
                <div className="submission-row" key={s.id}><div><strong>{s.name}</strong><span>{s.country} · {s.category}</span></div>
                  <button onClick={() => {
                    const next = submissions.map(x => x.id === s.id ? { ...x, status: 'approved' } : x)
                    const approved = next.find(x => x.id === s.id)
                    const code = Object.entries(countryCodeNames).find(([, name]) => name === approved.country)?.[0] || ''
                    const channel = {
                      id: approved.id,
                      name: approved.name,
                      logo: approved.logo || '',
                      group: approved.country,
                      countryCode: code,
                      region: approved.region,
                      category: approved.category,
                      streamUrl: approved.stream || '',
                      officialWebsite: approved.website || '',
                      description: approved.description || '',
                      approvalStatus: 'approved',
                    }
                    setChannels(current => {
                      const merged = [...current, channel]
                      localStorage.setItem('worldtv-channels', JSON.stringify(merged))
                      return merged
                    })
                    setSubmissions(next); localStorage.setItem('worldtv-submissions', JSON.stringify(next))
                  }}>Approve</button><button onClick={() => {
                    const next = submissions.map(x => x.id === s.id ? { ...x, status: 'rejected' } : x)
                    setSubmissions(next); localStorage.setItem('worldtv-submissions', JSON.stringify(next))
                  }}>Reject</button></div>
              ))}
          </div>
        </Modal>
      )}
    </main>
  )
}

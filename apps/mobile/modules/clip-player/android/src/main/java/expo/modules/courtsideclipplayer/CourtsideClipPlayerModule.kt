package expo.modules.courtsideclipplayer

import android.content.Context
import android.graphics.SurfaceTexture
import android.media.MediaPlayer
import android.net.Uri
import android.os.Build
import android.view.Gravity
import android.view.Surface
import android.view.TextureView
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView

class CourtsideClipPlayerModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("CourtsideClipPlayer")
    View(CourtsideClipPlayerView::class) {
      Events("onPlaybackError", "onPlaybackEnd", "onPlaybackProgress")
      Prop("url") { view: CourtsideClipPlayerView, value: String -> view.load(value) }
      Prop("playing") { view: CourtsideClipPlayerView, value: Boolean -> view.playing = value }
      Prop("seek") { view: CourtsideClipPlayerView, value: Map<String, Double> -> view.seek((value["positionMs"] ?: 0.0).toInt()) }
    }
  }
}

/**
 * MediaPlayer is used directly because VideoView logs the whole URI, signature included, when it can't open it.
 */
class CourtsideClipPlayerView(context: Context, appContext: AppContext) : ExpoView(context, appContext), TextureView.SurfaceTextureListener {
  override val shouldUseAndroidLayout = true
  private val texture = TextureView(context)
  private val onPlaybackError by EventDispatcher()
  private val onPlaybackEnd by EventDispatcher()
  private val onPlaybackProgress by EventDispatcher()
  private var player: MediaPlayer? = null
  private var surface: Surface? = null
  private var url: String? = null
  private var prepared = false
  private var videoWidth = 0
  private var videoHeight = 0
  private var lastPosition = -1
  private val progress = object : Runnable {
    override fun run() {
      val position = if (prepared) player?.currentPosition ?: 0 else 0
      if (videoWidth > 0 && position != lastPosition) {
        lastPosition = position
        onPlaybackProgress(mapOf("positionMs" to position, "width" to videoWidth, "height" to videoHeight))
      }
      postDelayed(this, 50)
    }
  }

  var playing = false
    set(value) {
      field = value
      if (!prepared) return
      if (value) player?.start() else player?.pause()
    }

  init {
    gravity = Gravity.CENTER
    texture.surfaceTextureListener = this
    addView(texture, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
  }

  fun load(value: String) {
    if (Uri.parse(value).scheme != "https") {
      onPlaybackError(emptyMap())
      return
    }
    url = value
    open()
  }

  private fun open() {
    release()
    val source = url ?: return
    val target = surface ?: return
    val next = MediaPlayer()
    player = next
    try {
      next.setOnErrorListener { _, _, _ ->
        onPlaybackError(emptyMap())
        true
      }
      next.setOnPreparedListener {
        prepared = true
        videoWidth = it.videoWidth
        videoHeight = it.videoHeight
        lastPosition = -1
        fit()
        if (playing) it.start() else it.seekTo(1)
      }
      next.setOnCompletionListener {
        it.seekTo(0)
        onPlaybackEnd(emptyMap())
      }
      next.setSurface(target)
      next.setDataSource(source)
      next.prepareAsync()
    } catch (_: Exception) {
      // The exception text can carry the signed URL, so it is dropped.
      release()
      onPlaybackError(emptyMap())
    }
  }

  private fun release() {
    prepared = false
    player?.release()
    player = null
  }

  /** Letterboxes the frame the same way the overlay maps landmarks onto it. */
  private fun fit() {
    if (videoWidth == 0 || videoHeight == 0 || texture.width == 0 || texture.height == 0) return
    val scale = minOf(texture.width.toFloat() / videoWidth, texture.height.toFloat() / videoHeight)
    val matrix = android.graphics.Matrix()
    matrix.setScale(videoWidth * scale / texture.width, videoHeight * scale / texture.height, texture.width / 2f, texture.height / 2f)
    texture.setTransform(matrix)
  }

  fun seek(ms: Int) {
    if (!prepared) return
    // The default stops at the previous keyframe, which can miss the requested swing frame.
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) player?.seekTo(ms.toLong(), MediaPlayer.SEEK_CLOSEST)
    else player?.seekTo(ms)
  }

  override fun onSurfaceTextureAvailable(texture: SurfaceTexture, width: Int, height: Int) {
    surface = Surface(texture)
    open()
  }

  override fun onSurfaceTextureSizeChanged(texture: SurfaceTexture, width: Int, height: Int) = fit()

  override fun onSurfaceTextureDestroyed(texture: SurfaceTexture): Boolean {
    release()
    surface?.release()
    surface = null
    return true
  }

  override fun onSurfaceTextureUpdated(texture: SurfaceTexture) = Unit

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    post(progress)
  }

  override fun onDetachedFromWindow() {
    removeCallbacks(progress)
    release()
    super.onDetachedFromWindow()
  }
}

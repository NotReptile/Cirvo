//! Convert the duplication texture on the GPU before crossing the WebView
//! process boundary. NV12 readback needs 1.5 bytes/pixel versus 4 for BGRA.
use std::mem::ManuallyDrop;
use windows::{
    core::{Interface, Result},
    Win32::Graphics::{Direct3D11::*, Dxgi::Common::*},
};

pub(super) struct Converter {
    video: ID3D11VideoDevice,
    context: ID3D11VideoContext1,
    caps: ID3D11VideoProcessorEnumerator,
    processor: ID3D11VideoProcessor,
    image: ID3D11Texture2D,
    output: ID3D11VideoProcessorOutputView,
    readback: ID3D11Texture2D,
    width: usize,
    rows: usize,
}

impl Converter {
    pub(super) fn new(
        device: &ID3D11Device,
        immediate: &ID3D11DeviceContext,
        width: u32,
        height: u32,
    ) -> Result<Self> {
        unsafe {
            let video: ID3D11VideoDevice = device.cast()?;
            let context: ID3D11VideoContext1 = immediate.cast()?;
            let rate = DXGI_RATIONAL {
                Numerator: 60,
                Denominator: 1,
            };
            let caps =
                video.CreateVideoProcessorEnumerator(&D3D11_VIDEO_PROCESSOR_CONTENT_DESC {
                    InputFrameFormat: D3D11_VIDEO_FRAME_FORMAT_PROGRESSIVE,
                    InputFrameRate: rate,
                    InputWidth: width,
                    InputHeight: height,
                    OutputFrameRate: rate,
                    OutputWidth: width,
                    OutputHeight: height,
                    Usage: D3D11_VIDEO_USAGE_PLAYBACK_NORMAL,
                })?;
            let processor = video.CreateVideoProcessor(&caps, 0)?;
            context.VideoProcessorSetStreamAutoProcessingMode(&processor, 0, false);
            context.VideoProcessorSetStreamColorSpace1(
                &processor,
                0,
                DXGI_COLOR_SPACE_RGB_FULL_G22_NONE_P709,
            );
            context.VideoProcessorSetOutputColorSpace1(
                &processor,
                DXGI_COLOR_SPACE_YCBCR_STUDIO_G22_LEFT_P709,
            );

            let mut desc = D3D11_TEXTURE2D_DESC {
                Width: width,
                Height: height,
                MipLevels: 1,
                ArraySize: 1,
                Format: DXGI_FORMAT_NV12,
                SampleDesc: DXGI_SAMPLE_DESC {
                    Count: 1,
                    Quality: 0,
                },
                Usage: D3D11_USAGE_DEFAULT,
                BindFlags: D3D11_BIND_RENDER_TARGET.0 as u32,
                ..Default::default()
            };
            let mut image = None;
            device.CreateTexture2D(&desc, None, Some(&mut image))?;
            let image = image.ok_or_else(windows::core::Error::empty)?;
            let mut output = None;
            video.CreateVideoProcessorOutputView(
                &image,
                &caps,
                &D3D11_VIDEO_PROCESSOR_OUTPUT_VIEW_DESC {
                    ViewDimension: D3D11_VPOV_DIMENSION_TEXTURE2D,
                    ..Default::default()
                },
                Some(&mut output),
            )?;
            desc.BindFlags = 0;
            desc.Usage = D3D11_USAGE_STAGING;
            desc.CPUAccessFlags = D3D11_CPU_ACCESS_READ.0 as u32;
            let mut readback = None;
            device.CreateTexture2D(&desc, None, Some(&mut readback))?;
            Ok(Self {
                video,
                context,
                caps,
                processor,
                image,
                output: output.ok_or_else(windows::core::Error::empty)?,
                readback: readback.ok_or_else(windows::core::Error::empty)?,
                width: width as usize,
                rows: height as usize * 3 / 2,
            })
        }
    }

    pub(super) fn copy(
        &self,
        immediate: &ID3D11DeviceContext,
        texture: &ID3D11Texture2D,
        dest: &mut [u8],
    ) -> Result<()> {
        unsafe {
            let mut input = None;
            self.video.CreateVideoProcessorInputView(
                texture,
                &self.caps,
                &D3D11_VIDEO_PROCESSOR_INPUT_VIEW_DESC {
                    ViewDimension: D3D11_VPIV_DIMENSION_TEXTURE2D,
                    ..Default::default()
                },
                Some(&mut input),
            )?;
            let mut stream = D3D11_VIDEO_PROCESSOR_STREAM {
                Enable: true.into(),
                pInputSurface: ManuallyDrop::new(input),
                ..Default::default()
            };
            let result = self.context.VideoProcessorBlt(
                &self.processor,
                &self.output,
                0,
                std::slice::from_ref(&stream),
            );
            ManuallyDrop::drop(&mut stream.pInputSurface);
            result?;
            immediate.CopyResource(&self.readback, &self.image);
            let mut map = D3D11_MAPPED_SUBRESOURCE::default();
            immediate.Map(&self.readback, 0, D3D11_MAP_READ, 0, Some(&mut map))?;
            let stride = map.RowPitch as usize;
            let valid = !map.pData.is_null()
                && stride >= self.width
                && dest.len() >= self.width * self.rows;
            if valid {
                let src = std::slice::from_raw_parts(map.pData.cast::<u8>(), stride * self.rows);
                let out = &mut dest[..self.width * self.rows];
                if stride == self.width {
                    out.copy_from_slice(src);
                } else {
                    for (dst, row) in out
                        .chunks_exact_mut(self.width)
                        .zip(src.chunks_exact(stride))
                    {
                        dst.copy_from_slice(&row[..self.width]);
                    }
                }
            }
            immediate.Unmap(&self.readback, 0);
            if valid {
                Ok(())
            } else {
                Err(windows::core::Error::empty())
            }
        }
    }
}

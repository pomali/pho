#[cfg(target_os = "macos")]
mod imp {
    use crate::error::{AppError, AppResult};
    use image::{DynamicImage, RgbImage};
    use std::ffi::c_void;
    use std::os::unix::ffi::OsStrExt;
    use std::path::Path;

    type CFTypeRef = *const c_void;
    type CFAllocatorRef = *const c_void;
    type CFURLRef = *const c_void;
    type CFDictionaryRef = *const c_void;
    type CFNumberRef = *const c_void;
    type CFStringRef = *const c_void;
    type CGImageSourceRef = *const c_void;
    type CGImageRef = *const c_void;
    type CGColorSpaceRef = *const c_void;
    type CGContextRef = *const c_void;

    const K_CF_NUMBER_SINT32_TYPE: isize = 3;
    // kCGImageAlphaNoneSkipLast (5) | kCGBitmapByteOrder32Big (4 << 12)
    const BITMAP_INFO_RGBX: u32 = 5 | (4 << 12);

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct CGPoint {
        x: f64,
        y: f64,
    }

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct CGSize {
        width: f64,
        height: f64,
    }

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct CGRect {
        origin: CGPoint,
        size: CGSize,
    }

    #[link(name = "CoreFoundation", kind = "framework")]
    unsafe extern "C" {
        static kCFBooleanTrue: CFTypeRef;
        static kCFTypeDictionaryKeyCallBacks: c_void;
        static kCFTypeDictionaryValueCallBacks: c_void;

        fn CFURLCreateFromFileSystemRepresentation(
            allocator: CFAllocatorRef,
            buffer: *const u8,
            buf_len: isize,
            is_directory: bool,
        ) -> CFURLRef;
        fn CFDictionaryCreate(
            allocator: CFAllocatorRef,
            keys: *const CFTypeRef,
            values: *const CFTypeRef,
            num_values: isize,
            key_callbacks: *const c_void,
            value_callbacks: *const c_void,
        ) -> CFDictionaryRef;
        fn CFDictionaryGetValue(the_dict: CFDictionaryRef, key: CFTypeRef) -> CFTypeRef;
        fn CFNumberCreate(
            allocator: CFAllocatorRef,
            the_type: isize,
            value_ptr: *const c_void,
        ) -> CFNumberRef;
        fn CFNumberGetValue(
            number: CFNumberRef,
            the_type: isize,
            value_ptr: *mut c_void,
        ) -> bool;
        fn CFRelease(cf: CFTypeRef);
    }

    #[link(name = "ImageIO", kind = "framework")]
    unsafe extern "C" {
        static kCGImageSourceCreateThumbnailFromImageAlways: CFStringRef;
        static kCGImageSourceCreateThumbnailWithTransform: CFStringRef;
        static kCGImageSourceThumbnailMaxPixelSize: CFStringRef;
        static kCGImagePropertyPixelWidth: CFStringRef;
        static kCGImagePropertyPixelHeight: CFStringRef;
        static kCGImagePropertyOrientation: CFStringRef;

        fn CGImageSourceCreateWithURL(url: CFURLRef, options: CFDictionaryRef) -> CGImageSourceRef;
        fn CGImageSourceCopyPropertiesAtIndex(
            isrc: CGImageSourceRef,
            index: usize,
            options: CFDictionaryRef,
        ) -> CFDictionaryRef;
        fn CGImageSourceCreateThumbnailAtIndex(
            isrc: CGImageSourceRef,
            index: usize,
            options: CFDictionaryRef,
        ) -> CGImageRef;
    }

    #[link(name = "CoreGraphics", kind = "framework")]
    unsafe extern "C" {
        static kCGColorSpaceSRGB: CFStringRef;

        fn CGImageGetWidth(image: CGImageRef) -> usize;
        fn CGImageGetHeight(image: CGImageRef) -> usize;
        fn CGImageRelease(image: CGImageRef);
        fn CGColorSpaceCreateWithName(name: CFStringRef) -> CGColorSpaceRef;
        fn CGColorSpaceRelease(space: CGColorSpaceRef);
        fn CGBitmapContextCreate(
            data: *mut c_void,
            width: usize,
            height: usize,
            bits_per_component: usize,
            bytes_per_row: usize,
            space: CGColorSpaceRef,
            bitmap_info: u32,
        ) -> CGContextRef;
        fn CGContextDrawImage(c: CGContextRef, rect: CGRect, image: CGImageRef);
        fn CGContextRelease(c: CGContextRef);
    }

    pub struct DecodedImage {
        pub image: DynamicImage,
        pub orig_width: u32,
        pub orig_height: u32,
    }

    pub fn decode_thumbnail_and_dims(path: &Path, max_dim: u32) -> AppResult<DecodedImage> {
        let bytes = path.as_os_str().as_bytes();
        unsafe {
            let url = CFURLCreateFromFileSystemRepresentation(
                std::ptr::null(),
                bytes.as_ptr(),
                bytes.len() as isize,
                false,
            );
            if url.is_null() {
                return Err(AppError::Message(format!(
                    "Failed to create CFURL for {}",
                    path.display()
                )));
            }

            let source = CGImageSourceCreateWithURL(url, std::ptr::null());
            CFRelease(url);
            if source.is_null() {
                return Err(AppError::Message(format!(
                    "ImageIO failed to open {}",
                    path.display()
                )));
            }

            // Read original pixel dimensions & EXIF orientation from header without full decode
            let mut orig_w: i32 = 0;
            let mut orig_h: i32 = 0;
            let mut orientation: i32 = 1;
            let props = CGImageSourceCopyPropertiesAtIndex(source, 0, std::ptr::null());
            if !props.is_null() {
                let w_val = CFDictionaryGetValue(props, kCGImagePropertyPixelWidth);
                if !w_val.is_null() {
                    CFNumberGetValue(w_val, K_CF_NUMBER_SINT32_TYPE, &mut orig_w as *mut i32 as *mut c_void);
                }
                let h_val = CFDictionaryGetValue(props, kCGImagePropertyPixelHeight);
                if !h_val.is_null() {
                    CFNumberGetValue(h_val, K_CF_NUMBER_SINT32_TYPE, &mut orig_h as *mut i32 as *mut c_void);
                }
                let o_val = CFDictionaryGetValue(props, kCGImagePropertyOrientation);
                if !o_val.is_null() {
                    CFNumberGetValue(o_val, K_CF_NUMBER_SINT32_TYPE, &mut orientation as *mut i32 as *mut c_void);
                }
                CFRelease(props);
            }

            // Orientations 5..=8 swap width and height
            if (5..=8).contains(&orientation) {
                std::mem::swap(&mut orig_w, &mut orig_h);
            }

            // Build thumbnail options dictionary
            let max_px = max_dim as i32;
            let max_px_num = CFNumberCreate(
                std::ptr::null(),
                K_CF_NUMBER_SINT32_TYPE,
                &max_px as *const i32 as *const c_void,
            );

            let keys = [
                kCGImageSourceCreateThumbnailFromImageAlways,
                kCGImageSourceCreateThumbnailWithTransform,
                kCGImageSourceThumbnailMaxPixelSize,
            ];
            let values = [kCFBooleanTrue, kCFBooleanTrue, max_px_num];

            let opts = CFDictionaryCreate(
                std::ptr::null(),
                keys.as_ptr(),
                values.as_ptr(),
                3,
                &kCFTypeDictionaryKeyCallBacks as *const c_void,
                &kCFTypeDictionaryValueCallBacks as *const c_void,
            );
            CFRelease(max_px_num);

            let cg_img = CGImageSourceCreateThumbnailAtIndex(source, 0, opts);
            CFRelease(opts);
            CFRelease(source);

            if cg_img.is_null() {
                return Err(AppError::Message(format!(
                    "ImageIO failed to decode thumbnail for {}",
                    path.display()
                )));
            }

            let w = CGImageGetWidth(cg_img);
            let h = CGImageGetHeight(cg_img);
            if w == 0 || h == 0 {
                CGImageRelease(cg_img);
                return Err(AppError::Message("Decoded image has zero dimensions".into()));
            }

            let bytes_per_row = w * 4;
            let mut rgba = vec![0u8; bytes_per_row * h];
            let color_space = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
            let ctx = CGBitmapContextCreate(
                rgba.as_mut_ptr() as *mut c_void,
                w,
                h,
                8,
                bytes_per_row,
                color_space,
                BITMAP_INFO_RGBX,
            );
            CGColorSpaceRelease(color_space);

            if ctx.is_null() {
                CGImageRelease(cg_img);
                return Err(AppError::Message("Failed to create CGBitmapContext".into()));
            }

            let rect = CGRect {
                origin: CGPoint { x: 0.0, y: 0.0 },
                size: CGSize {
                    width: w as f64,
                    height: h as f64,
                },
            };
            CGContextDrawImage(ctx, rect, cg_img);
            CGContextRelease(ctx);
            CGImageRelease(cg_img);

            // Convert RGBX -> RgbImage
            let mut rgb = Vec::with_capacity(w * h * 3);
            for chunk in rgba.chunks_exact(4) {
                rgb.push(chunk[0]);
                rgb.push(chunk[1]);
                rgb.push(chunk[2]);
            }

            let rgb_img = RgbImage::from_raw(w as u32, h as u32, rgb)
                .ok_or_else(|| AppError::Message("Failed to build RgbImage from CG buffer".into()))?;

            let final_w = if orig_w > 0 { orig_w as u32 } else { w as u32 };
            let final_h = if orig_h > 0 { orig_h as u32 } else { h as u32 };

            Ok(DecodedImage {
                image: DynamicImage::ImageRgb8(rgb_img),
                orig_width: final_w,
                orig_height: final_h,
            })
        }
    }

    /// Decodes the image at full native resolution (with EXIF orientation and sRGB conversion).
    pub fn decode_full_res(path: &Path) -> AppResult<DynamicImage> {
        let bytes = path.as_os_str().as_bytes();
        unsafe {
            let url = CFURLCreateFromFileSystemRepresentation(
                std::ptr::null(),
                bytes.as_ptr(),
                bytes.len() as isize,
                false,
            );
            if url.is_null() {
                return Err(AppError::Message(format!(
                    "Failed to create CFURL for {}",
                    path.display()
                )));
            }
            let source = CGImageSourceCreateWithURL(url, std::ptr::null());
            CFRelease(url);
            if source.is_null() {
                return Err(AppError::Message(format!(
                    "ImageIO failed to open {}",
                    path.display()
                )));
            }

            let mut orig_w: i32 = 0;
            let mut orig_h: i32 = 0;
            let props = CGImageSourceCopyPropertiesAtIndex(source, 0, std::ptr::null());
            if !props.is_null() {
                let w_val = CFDictionaryGetValue(props, kCGImagePropertyPixelWidth);
                if !w_val.is_null() {
                    CFNumberGetValue(w_val, K_CF_NUMBER_SINT32_TYPE, &mut orig_w as *mut i32 as *mut c_void);
                }
                let h_val = CFDictionaryGetValue(props, kCGImagePropertyPixelHeight);
                if !h_val.is_null() {
                    CFNumberGetValue(h_val, K_CF_NUMBER_SINT32_TYPE, &mut orig_h as *mut i32 as *mut c_void);
                }
                CFRelease(props);
            }
            CFRelease(source);

            let max_dim = orig_w.max(orig_h).max(4096) as u32;
            let decoded = decode_thumbnail_and_dims(path, max_dim)?;
            Ok(decoded.image)
        }
    }
}

#[cfg(target_os = "macos")]
pub use imp::{decode_full_res, decode_thumbnail_and_dims};

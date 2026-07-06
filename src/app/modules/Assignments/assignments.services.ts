import httpStatus from "http-status";
import ApiError from "../../../errors/ApiErrors";
import catchError from "../../../errors/catchError";
import prisma from "../../../shared/prisma";
import { TAssignments, TMaterials } from "./assignments.interface";
import { getSocketIO } from "../../../socket/connectSocket";
import { UserRole } from "@prisma/client";
import PrismaQueryBuilder from "../../builder/PrismaQueryBuilder";
import { deleteByPattern, deleteCache, getCache, setCache } from "../../../config/redis";
import { searchableAssignment } from "./assignments.constant";
import { deleteFileIfExists } from "../../../utils/deleteFiles/deleteFileIfExists";


const createAssignmentsIntoDb = async (
  teacherId: string,
  payload: TAssignments
):Promise<{status: boolean, message: string}> => {
  try {
   
    if (
      !payload.assignmentTitle ||
      !payload.assignmentType ||
      !payload.assignmentDueDate ||
      !payload.description ||
      !payload.classDistributionId ||
      !payload.subscriptionId
    ) {
      throw new ApiError(
        httpStatus.BAD_REQUEST,
        "Required fields missing"
      );
    }
    const isExistClassDistributionId =
      await prisma.classDistribution.findFirst({
        where: {
          id: payload.classDistributionId,
          subscriptionId: payload.subscriptionId,
          teacherId,
        },
        select: {
          students: {
            select: {
              id: true,
            },
          },
        },
      });

    if (!isExistClassDistributionId) {
      throw new ApiError(
        httpStatus.NOT_FOUND,
        "Class distribution not found"
      );
    };
    

    const result = await prisma.$transaction(async (tx) => {
      const assignment = await tx.classAssignment.create({
        data: {
          assignmentTitle: payload.assignmentTitle,
          assignmentType: payload.assignmentType,
          assignmentDueDate: payload.assignmentDueDate,
          description: payload.description,
          attachmentFiles: payload.attachmentFiles ?? [],
          classDistributionId: payload.classDistributionId,
          subscriptionId: payload.subscriptionId,
        },
      });

     
      if (isExistClassDistributionId.students?.length) {
        await tx.notification.createMany({
          data: isExistClassDistributionId.students.map((student) => ({
            title: "📚 New Assignment Added",
            message: `A new assignment has been uploaded.`,
            studentId: student.id,
            subscriptionId: payload.subscriptionId!,
          })),
        });
      }

      return assignment;
    });

    const io = getSocketIO() as any;

    const notificationPayload = {
      id: Date.now(),
      title: "📚 New Assignment Added",
      message: `A new assignment has been uploaded.`,
      createdBy: UserRole.TEACHER,
      timestamp: new Date().toISOString(),
    };

   
    io.to(`class::${payload.classDistributionId}`).emit(
      "notification",
      notificationPayload
    );

    if (isExistClassDistributionId.students?.length) {
      isExistClassDistributionId.students.forEach((student) => {
        io.to(`user::${student.id}`).emit(
          "notification",
          notificationPayload
        );
      });
    }

    return result  && {
        status: true , 
        message:"A new assignment has been uploaded"
    };
  } catch (error) {
    return catchError(error);
  }
};

const findBySpecificTeacherAssignmentIntoDb = async (
  teacherId: string,
  query: Record<string, unknown>
) => {
  try {

    const cacheKey = `teacher-assignments:${teacherId}:${JSON.stringify(
      query
    )}`;

    const cachedData = await getCache(cacheKey);
    if (cachedData) {
      return cachedData;
    }

    const queryBuilder = new PrismaQueryBuilder(query)
      .search(searchableAssignment)
      .filter()
      .sort()
      .paginate();

    const queryOptions = queryBuilder.build();

    
    const {
      assignmentType,
      assessmentAvailable,
      fromDate,
      toDate,
    } = query;

    const extraFilter: Record<string, any> = {};

    // ✅ Assignment Type
    if (assignmentType) {
      extraFilter.assignmentType = assignmentType;
    }

    // ✅ Assessment
    if (assessmentAvailable !== undefined) {
      extraFilter.assessmentAvailable =
        assessmentAvailable === "true";
    }

    // ✅ Date Range
    if (fromDate || toDate) {
      extraFilter.assignmentDueDate = {};

      if (fromDate) {
        extraFilter.assignmentDueDate.gte = new Date(
          fromDate as string
        );
      }

      if (toDate) {
        extraFilter.assignmentDueDate.lte = new Date(
          toDate as string
        );
      }
    };



    // ✅ Main Query
    const result = await prisma.classAssignment.findMany({
      where: {

        classDistributions: {
          teacherId,
        },

        ...extraFilter,
        ...queryOptions.where,
      },

      orderBy: queryOptions.orderBy,

      skip: queryOptions.skip,
      take: queryOptions.take,

      select: {
        id: true,
        assignmentTitle: true,
        assignmentType: true,
        assignmentDueDate: true,
        description: true,
        attachmentFiles: true,
        assessmentAvailable: true,
        createdAt: true,
        updatedAt: true,

        classDistributions: {
          select: {
            id: true,
            classLevel: true,
          },
        },
      },
    });

    // ✅ Total Count
    const totalAssignments =
      await prisma.classAssignment.count({
        where: {
         
          classDistributions: {
            teacherId,
          },

          ...extraFilter,
          ...queryOptions.where,
        },
      });

    // ✅ Pagination Meta
    const page = Number(query.page) || 1;
    const limit = Number(query.limit) || 10;

    
    const responseData = {
      meta: {
        page,
        limit,
        total: totalAssignments,
        totalPage: Math.ceil(
          totalAssignments / limit
        ),
      },

      data: result,
    };

    
    await setCache(cacheKey, responseData, 600);

    return responseData;
  } catch (error) {
    return catchError(
      error,
      "Error fetching teacher assignments"
    );
  }
};

const findBySpecificAssignmentIntoDb=async(id:string)=>{

   try{

     return await prisma.classAssignment.findUnique({where:{id},
     select:{
         id: true,
        assignmentTitle: true,
        assignmentType: true,
        assignmentDueDate: true,
        description: true,
        attachmentFiles: true,
        createdAt: true,
        updatedAt: true,
    }});


   }
   catch(error){
    return catchError(
      error,
      "Error fetching teacher assignments"
    );
   }

  
};



const updateClassTeacherAssignmentIntoDb = async (
  id: string,
  payload: Partial<TAssignments>
):Promise<{status: boolean, message:string}> => {
  try {
    const existing = await prisma.classAssignment.findUnique({
      where: { id },
      select: {
        id: true,
        attachmentFiles: true,
      },
    });

    if (!existing) {
      throw new ApiError(httpStatus.NOT_FOUND, "Assignment not found", "");
    }


    const updateData: Partial<TAssignments> = {};

    const fieldMap: (keyof TAssignments)[] = [
      "assignmentTitle",
      "assignmentType",
      "assignmentDueDate",
      "description"
     
    ];

    fieldMap.forEach((field) => {
      const value = payload[field];

      if (value !== undefined) {
        if (typeof value === "string") {
          updateData[field] = value.trim() as any;
        } else {
          updateData[field] = value as any;
        }
      }
    });
    if (payload.attachmentFiles?.length) {
      updateData.attachmentFiles = payload.attachmentFiles;

      existing.attachmentFiles?.forEach(deleteFileIfExists);
    }


   await prisma.classAssignment.update({
      where: { id },
      data: updateData,
    });

    return {
      status: true,
      message: "Assignment updated successfully",
      
    };
  } catch (error) {
    return catchError(error);
  }
};

const deleteClassAssignmentIntoDb = async (
  id: string
): Promise<{ status: boolean; message: string }> => {
  try {

    const existing = await prisma.classAssignment.findUnique({
      where: { id },
      select: {
        id: true,
        attachmentFiles: true,
      },
    });

    if (!existing) {
      throw new ApiError(httpStatus.NOT_FOUND, "Assignment not found", "");
    }

    if (existing.attachmentFiles?.length) {
      existing.attachmentFiles.forEach(deleteFileIfExists);
    }

    await prisma.classAssignment.delete({
      where: { id },
    });

    await deleteCache(`class-assignment:${id}`);


    await deleteByPattern(`class-assignment:*`);

    return {
      status: true,
      message: "Assignment deleted successfully",
    };
  } catch (error) {
    throw catchError(error);
  }
};

const createClassMaterialsIntoDb = async (
  payload: TMaterials,
  teacherId: string
) => {
  try {
    const isExistClassDistributionId =
      await prisma.classDistribution.findFirst({
        where: {
          id: payload.classDistributionId,
          subscriptionId: payload.subscriptionId,
          teacherId,
        },
        select: {
          students: {
            select: {
              id: true,
            },
          },
        },
      });

    if (!isExistClassDistributionId) {
      throw new ApiError(
        httpStatus.NOT_FOUND,
        "Class distribution not found"
      );
    }

    if (!payload.materialType) {
      throw new ApiError(
        httpStatus.BAD_REQUEST,
        "materialType is required"
      );
    }

    if (
      (!payload.materialFiles ||
        payload.materialFiles.length < 1) &&
      !payload.external_link
    ) {
      throw new ApiError(
        httpStatus.BAD_REQUEST,
        "Material file or external link is required"
      );
    }

    const result = await prisma.$transaction(
      async (tx) => {

        const createdMaterial =
          await tx.classMaterial.create({
            data: {
              subscriptionId:
                payload.subscriptionId!,

              classDistributionId:
                payload.classDistributionId!,

              materialType:payload.materialType,

              description:
                payload.description,

              materialFiles:
                payload.materialFiles || [],

              external_link:
                payload.external_link,
            },
          });

        if (
          isExistClassDistributionId.students
            ?.length
        ) {

          await tx.notification.createMany({
            data:
              isExistClassDistributionId.students.map(
                (student) => ({
                  title:
                    "📚 New Material Added",

                  message:
                    "A new class material has been uploaded.",

                  studentId: student.id,

                  subscriptionId:
                    payload.subscriptionId!,
                })
              ),
          });
        }

        return createdMaterial;
      }
    );

    const io = getSocketIO() as any;

    const notificationPayload = {
      id: Date.now(),

      title: "📚 New Material Added",

      message:
        "A new class material has been uploaded.",

      createdBy: UserRole.TEACHER,

      timestamp: new Date().toISOString(),
    };

    // ✅ Class Room Notification
    io.to(
      `class::${payload.classDistributionId}`
    ).emit(
      "notification",
      notificationPayload
    );

    // ✅ Individual Students Notification
    if (
      isExistClassDistributionId.students
        ?.length
    ) {

      isExistClassDistributionId.students.forEach(
        (student) => {

          io.to(`user::${student.id}`).emit(
            "notification",
            notificationPayload
          );
        }
      );
    }

    return  result && {
      status: true,

      message:
        "Class material uploaded successfully"
    };

  } catch (error) {

    throw catchError(error);
  }
};

const findBySpecificTeacherClassMaterialsIntoDb = async (
  classDistributionId: string,
  teacherId: string,
  query: Record<string, unknown>
) => {
  try {

    const cacheKey = `teacher-materials:${teacherId}:${classDistributionId}:${encodeURIComponent(
      JSON.stringify(query)
    )}`;

    const cachedData = await getCache(cacheKey);
    if (cachedData) return cachedData;

  
    const queryBuilder = new PrismaQueryBuilder(query)
      .search(['materialType']) 
      .filter()
      .sort()
      .paginate();

    const queryOptions = queryBuilder.build();

    const {
      materialType,
      fromDate,
      toDate,
    } = query;

    const extraFilter: any = {};

    if (materialType) {
      extraFilter.materialType = materialType;
    }

    
    if (fromDate || toDate) {
      extraFilter.createdAt = {};

      if (fromDate) {
        extraFilter.createdAt.gte = new Date(fromDate as string);
      }

      if (toDate) {
        extraFilter.createdAt.lte = new Date(toDate as string);
      }
    }

    
    const result = await prisma.classMaterial.findMany({
      where: {
        classDistributionId,

        classDistributions: {
          is: {
            teacherId,
          },
        },

        ...extraFilter,
        ...queryOptions.where,
      },

      orderBy: queryOptions.orderBy,

      skip: queryOptions.skip,
      take: queryOptions.take,

      select: {
        id: true,
        materialType: true,
        description: true,
        external_link: true,
        materialFiles: true,

        createdAt: true,
        updatedAt: true,

        classDistributions: {
          select: {
            id: true,
            classLevel: true,
          },
        },
      },
    });

  
    const totalMaterials = await prisma.classMaterial.count({
      where: {
        classDistributionId,

        classDistributions: {
          is: {
            teacherId,
          },
        },

        ...extraFilter,
        ...queryOptions.where,
      },
    });

    // ✅ Pagination safety
    const page = Math.max(Number(query.page) || 1, 1);
    const limit = Math.max(Number(query.limit) || 10, 1);

    const responseData = {
      meta: {
        page,
        limit,
        total: totalMaterials,
        totalPage: Math.ceil(totalMaterials / limit),
      },
      data: result,
    };

  
    await setCache(cacheKey, responseData, 600);

    return responseData;
  } catch (error) {
    throw catchError(
      error,
      "Error fetching teacher class materials"
    );
  }
};

const findBySpecificClassMaterialIntoDb=async(id: string)=>{

    try{

      return await prisma.classMaterial.findUnique({where:{id},select:{

        id: true,
        materialType: true,
        description: true,
        external_link: true,
        createdAt: true,
        updatedAt: true,

      }})

    }
    catch(error){
      throw catchError(error);
    }
};

const updateSpecificClassMaterialIntoDb = async (
  id: string,
  payload: Partial<TMaterials>
) => {
  try {
   
    const existing = await prisma.classMaterial.findUnique({
      where: { id },
    });

    if (!existing) {
      throw new ApiError(
        httpStatus.NOT_FOUND,
        "Class material not found"
      );
    }

  
    const updateData: Partial<TMaterials> = {};

    const fieldMap: (keyof TMaterials)[] = [
      "materialType",
      "description",
      "external_link",
    ];

    fieldMap.forEach((field) => {
      const value = payload[field];

      if (value !== undefined) {
        if (typeof value === "string") {
          updateData[field] = value.trim() as any;
        } else {
          updateData[field] = value as any;
        }
      }
    });


    if (payload.materialFiles !== undefined) {
      if (payload.materialFiles.length > 0) {
        updateData.materialFiles = payload.materialFiles;
      } else {
        // optional: allow clearing files
        updateData.materialFiles = [];
      }


      if (existing.materialFiles?.length) {
        existing.materialFiles.forEach(deleteFileIfExists);
      }
    }


    if (Object.keys(updateData).length === 0) {
      throw new ApiError(
        httpStatus.BAD_REQUEST,
        "No fields provided for update"
      );
    }

   
    const result = await prisma.classMaterial.update({
      where: { id },
      data: updateData,
    });

    return result && {
      success: true,
      message: "Class material updated successfully"
     
    };
  } catch (error) {
    throw catchError(error);
  }
};

const deleteClassMaterialsIntoDb = async (id: string) => {
  try {
    const existing = await prisma.classMaterial.findUnique({
      where: { id },
      select: {
        id: true,
        classDistributionId: true,
        materialFiles: true,
      },
    });

    if (!existing) {
      throw new ApiError(
        httpStatus.NOT_FOUND,
        "Class material not found"
      );
    }

    await prisma.classMaterial.delete({
      where: { id: existing.id },
    });

    if (existing.materialFiles?.length) {
      await Promise.allSettled(
        existing.materialFiles.map((file) =>
          deleteFileIfExists(file)
        )
      );
    }


    const classDistributionId =
      existing.classDistributionId;

      

    const teacherCachePattern =
      `teacher-materials:*:${classDistributionId}:*`;

    await deleteByPattern(teacherCachePattern);

    const singleCacheKey = `class-material:${id}`;
    await deleteCache(singleCacheKey);

    const classCacheKey =
      `class-materials:${classDistributionId}`;
    await deleteCache(classCacheKey);

    return {
      success: true,
      message: "Class material deleted successfully",
      deletedId: existing.id,
    };
  } catch (error) {
    throw catchError(error);
  }
};

const AssignmentsServices={
    createAssignmentsIntoDb,
    findBySpecificTeacherAssignmentIntoDb,
    findBySpecificAssignmentIntoDb,
    updateClassTeacherAssignmentIntoDb,
    deleteClassAssignmentIntoDb,
    createClassMaterialsIntoDb,
    findBySpecificTeacherClassMaterialsIntoDb,
    findBySpecificClassMaterialIntoDb,
    updateSpecificClassMaterialIntoDb,
    deleteClassMaterialsIntoDb
};

export default AssignmentsServices;

